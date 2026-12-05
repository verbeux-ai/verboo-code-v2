/** The bundled skill owns its registry candidate and extracted resource directory. */

import { Context } from '@deepseek-ai/cordis'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import SkillRegistry from '@deepseek-ai/dsh-skill'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ACL_DIAGNOSIS_SKILL, registerAclDiagnosisSkill } from '../src/acl-skill.ts'

vi.mock('node:fs/promises', { spy: true })

afterEach(() => {
  vi.mocked(readFile).mockReset()
  vi.mocked(mkdir).mockReset()
})

describe('bundled Windows ACL diagnosis skill', () => {
  it('registers the packaged body and removes the candidate on disposal', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SkillRegistry)
      const fiber = await ctx.plugin({
        name: 'acl-skill-registration',
        inject: ['skills'],
        apply: (inner: Context) => { registerAclDiagnosisSkill(inner) },
      })

      const catalog = await ctx.skills.list()
      expect(catalog.map(skill => skill.name)).toEqual([ACL_DIAGNOSIS_SKILL])
      const entry = catalog[0]!
      expect(entry.description.length).toBeGreaterThan(0)
      expect(entry.description.length).toBeLessThanOrEqual(500)
      expect(entry).toMatchObject({
        source: 'bundled',
        provider: 'dsh-windows-acl',
        invocation: { modelInvocable: true, userInvocable: true },
      })

      expect(entry.resourceBase).toBeUndefined()
      const [loaded, concurrent] = await Promise.all([
        ctx.skills.get(ACL_DIAGNOSIS_SKILL),
        ctx.skills.get(ACL_DIAGNOSIS_SKILL),
      ])
      expect(concurrent?.resourceBase).toEqual(loaded?.resourceBase)
      expect(loaded?.resourceBase).toMatchObject({ kind: 'directory' })
      if (loaded?.resourceBase?.kind !== 'directory') throw new Error('Missing physical skill resource directory')
      const resourceDirectory = loaded.resourceBase.path
      expect(readFileSync(join(resourceDirectory, 'scripts/diagnose-windows-sandbox-acl.ps1'), 'utf8'))
        .toBe(readFileSync(new URL('../assets/diagnose-windows-sandbox-acl/scripts/diagnose-windows-sandbox-acl.ps1', import.meta.url), 'utf8'))
      // The body names the bundled script — the repair path the model must use
      // instead of editing ACLs by hand.
      expect(loaded?.content).toContain('scripts\\diagnose-windows-sandbox-acl.ps1')
      // Leave room for the tool wrapper below the default 8192-character prune threshold.
      expect(loaded?.content.length).toBeLessThan(7_000)

      await fiber.dispose()
      expect(await ctx.skills.list()).toEqual([])
      expect(existsSync(resourceDirectory)).toBe(false)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('retries an incomplete catalog read without extracting resources', async () => {
    const ctx = new Context()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      await ctx.plugin(SkillRegistry)
      await ctx.plugin({ inject: ['skills'], apply: registerAclDiagnosisSkill })
      const read = vi.mocked(readFile)
      read.mockRejectedValueOnce(new Error('Packaged metadata was temporarily unavailable'))
      expect(await ctx.skills.snapshot()).toEqual({ skills: [], complete: false })
      expect(await ctx.skills.list()).toMatchObject([{ name: ACL_DIAGNOSIS_SKILL }])
      expect(read).toHaveBeenCalledTimes(2)
      expect(mkdir).not.toHaveBeenCalled()
    } finally {
      await ctx.fiber.dispose()
      warn.mockRestore()
    }
  })

  it('removes an incomplete extraction and allows another lookup of the same skill', async () => {
    const ctx = new Context()
    try {
      await ctx.plugin(SkillRegistry)
      await ctx.plugin({ inject: ['skills'], apply: registerAclDiagnosisSkill })
      const failure = new Error('The fixture resource directory could not be created')
      const create = vi.mocked(mkdir).mockRejectedValueOnce(failure)
      await expect(ctx.skills.get(ACL_DIAGNOSIS_SKILL)).rejects.toThrow(failure)
      const failedPath = create.mock.calls[0]?.[0]
      if (typeof failedPath !== 'string') throw new Error('Expected the failed extraction directory')
      expect(existsSync(dirname(failedPath))).toBe(false)
      const recovered = await ctx.skills.get(ACL_DIAGNOSIS_SKILL)
      expect(recovered?.resourceBase).toMatchObject({ kind: 'directory' })
      expect(create).toHaveBeenCalledTimes(2)
    } finally {
      await ctx.fiber.dispose()
    }
  })

  it('joins an extraction that fails while its owner is disposing', async () => {
    const ctx = new Context()
    const entered = Promise.withResolvers<string>()
    const pending = Promise.withResolvers<undefined>()
    const failure = new Error('The fixture resource directory became unavailable')
    try {
      await ctx.plugin(SkillRegistry)
      const fiber = await ctx.plugin({ inject: ['skills'], apply: registerAclDiagnosisSkill })
      await ctx.skills.list()
      const options = vi.mocked(readFile).mock.calls[0]?.[1]
      const lifetime = typeof options === 'object' && options !== null && 'signal' in options ? options.signal : undefined
      if (lifetime === undefined) throw new Error('Expected an owned read lifetime')
      vi.mocked(mkdir).mockImplementationOnce(async (path) => {
        entered.resolve(String(path))
        return pending.promise
      })
      const lookup = ctx.skills.get(ACL_DIAGNOSIS_SKILL)
      const rejected = expect(lookup).rejects.toThrow(failure)
      const directory = dirname(await entered.promise)
      const disposed = fiber.dispose()
      try {
        await vi.waitFor(() => { expect(lifetime.aborted).toBe(true) })
      } finally {
        pending.reject(failure)
      }
      await rejected
      await disposed
      expect(existsSync(directory)).toBe(false)
    } finally {
      pending.resolve(undefined)
      await ctx.fiber.dispose()
    }
  })

  it.each([
    ['missing frontmatter', '# Invalid skill', 'has no YAML frontmatter'],
    ['non-object metadata', '---\nnull\n---\nBody', 'has no description'],
    ['empty description', '---\ndescription: ""\n---\nBody', 'has no description'],
  ])('rejects an extracted skill with %s', async (_name, raw, message) => {
    const ctx = new Context()
    try {
      await ctx.plugin(SkillRegistry)
      await ctx.plugin({ name: 'acl-skill-invalid-resource', inject: ['skills'], apply: registerAclDiagnosisSkill })
      const skill = await ctx.skills.get(ACL_DIAGNOSIS_SKILL)
      if (skill?.resourceBase?.kind !== 'directory') throw new Error('Missing physical skill resource directory')
      writeFileSync(join(skill.resourceBase.path, 'SKILL.md'), raw)
      await expect(ctx.skills.get(ACL_DIAGNOSIS_SKILL)).rejects.toThrow(message)
    } finally {
      await ctx.fiber.dispose()
    }
  })
})
