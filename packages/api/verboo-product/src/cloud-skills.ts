/**
 * The skills of this computer on the servers where its projects work: those of its user and those of the installed plugins.
 * The skills of a project are among its files, which are already there.
 */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import { dshHomePath, resolveAgentsHome } from '@deepseek-ai/dsh-home-paths'
import type {} from '@deepseek-ai/dsh-skill'
import { parseSkillDocument } from '@deepseek-ai/dsh-skill-filesystem'
import { create } from 'tar'
import type { CloudHost } from './cloud-host.ts'
import { CloudLoans, type CloudLoansOwner } from './cloud-loans.ts'
import type { CloudProjects } from './cloud-projects.ts'

/** Time between two looks at the folders, which nobody watches while no conversation runs on this computer. */
const LOOK_MS = 10 * 60_000
/** Largest skill, and most that one computer sends. The server refuses an archive of more than 64 MB. */
const MAX_SKILL_BYTES = 16 * 1024 * 1024
const MAX_SKILL_FILES = 2_000
const MAX_BYTES = 48 * 1024 * 1024
/** The same order as on this computer, where the lowest rank wins a name. */
const USER_RANKS = { dsh: 400, agents: 500 } as const

/** What each machine makes by itself, and keys, as for the files of a project. */
const LEFT_OUT = new RegExp(`^(?:${[
  'node_modules', '\\.venv', 'venv', '__pycache__', '\\.git', '\\.DS_Store', 'Thumbs\\.db', 'desktop\\.ini', '.*\\.swp', '.*~',
  '\\.env(?!\\.(?:example|sample|template)$)(?:\\..*)?', '\\.dev\\.vars', '\\.netrc', '.*\\.(?:pem|p12|pfx)', 'id_(?:rsa|ecdsa|ed25519)',
].join('|')})$`, 'iu')

/** One skill on the disk of this computer. */
export interface LocalSkill {
  /** Folder with its `SKILL.md`, or one Markdown file. */
  readonly path: string
  /** Position among others of the same name; the lowest one wins. */
  readonly rank: number
  /** Whether only the user starts it, whatever its document says. */
  readonly onDemand: boolean
  /** Local path of the only project that has it. */
  readonly project?: string
}

interface Entry { readonly from: string; readonly to: string; readonly size: number; readonly changed: number }

interface ReadSkill { readonly document: NonNullable<ReturnType<typeof parseSkillDocument>>; readonly content: readonly Entry[] }

/** What a server receives: the list that its engine reads, and the files. */
interface Bundle { readonly list: object[]; readonly files: readonly Entry[]; readonly revision: string }

/** Keeps the skills equal on every server that needs them. */
export class CloudSkills extends CloudLoans {
  /** Skills that were already reported as too large. */
  private readonly told = new Set<string>()

  /**
   * @param ctx - Host context.
   * @param projects - durable record of what each server has.
   * @param owner - servers of this computer.
   * @param local - lists the skills of this computer.
   */
  constructor(
    private readonly ctx: Context, private readonly projects: CloudProjects, owner: CloudLoansOwner,
    private readonly local: () => Promise<readonly LocalSkill[]>,
  ) {
    super(owner)
    ctx.on('skills/change', () => { this.sync() })
    ctx.effect(() => {
      const looking = setInterval(() => { this.sync() }, LOOK_MS)
      looking.unref()
      return () => { clearInterval(looking) }
    }, 'Verboo cloud skills')
  }

  protected override async settle({ link, place }: CloudHost): Promise<void> {
    const bundle = this.owner.needs(place) ? await this.bundle(place) : undefined
    if (bundle === undefined) {
      const loan = this.projects.loan('skills', place)
      if (loan === undefined) return
      await link.skills(loan.id, null)
      await this.projects.endLoan('skills', place)
      this.given.delete(place)
      return
    }
    if (this.given.get(place) === bundle.revision) return
    const from = await this.projects.lend('skills', place)
    const there = await link.skillsOf(from)
    // A server from before this feature takes none.
    if (there !== undefined && there !== bundle.revision) await this.send(link, from, bundle)
    this.given.set(place, bundle.revision)
  }

  private async send(link: CloudHost['link'], from: string, { files, list, revision }: Bundle): Promise<void> {
    const folder = await mkdtemp(join(tmpdir(), 'verboo-skills-'))
    try {
      await writeFile(join(folder, 'skills.json'), JSON.stringify({ skills: list }))
      for (const file of files) {
        const to = join(folder, file.to)
        await mkdir(dirname(to), { recursive: true })
        await copyFile(file.from, to)
      }
      await link.skills(from, { revision, archive: Readable.from(create({ cwd: folder, gzip: true, portable: true }, ['.'])) })
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }

  /** Read what one server needs, or nothing when this computer has no skills for it. */
  private async bundle(place: string): Promise<Bundle | undefined> {
    const there = new Map(this.projects.all().flatMap(([path, { server, directory }]) =>
      server === place && directory !== undefined ? [[path, directory]] : []))
    const list: object[] = []
    const files: Entry[] = []
    const taken = new Set<string>()
    const folders = new Set<string>()
    let bytes = 0
    for (const skill of (await this.local()).toSorted((a, b) => a.rank - b.rank)) {
      const project = skill.project === undefined ? undefined : there.get(skill.project)
      if (skill.project !== undefined && project === undefined) continue
      const read = await this.read(skill)
      if (read === undefined || taken.has(`${project ?? ''}\n${read.document.name}`)) continue
      const { document, content } = read
      const size = content.reduce((sum, file) => sum + file.size, 0)
      if (size > MAX_SKILL_BYTES || content.length > MAX_SKILL_FILES || bytes + size > MAX_BYTES) {
        this.tooLarge(document.name)
        continue
      }
      bytes += size
      taken.add(`${project ?? ''}\n${document.name}`)
      let folder = document.name
      for (let copy = 2; folders.has(folder); copy++) folder = `${document.name}-${String(copy)}`
      folders.add(folder)
      files.push(...content.map(file => ({ ...file, to: join(folder, file.to) })))
      list.push({
        name: document.name, description: document.description, rank: skill.rank, folder,
        ...document.whenToUse === undefined ? {} : { whenToUse: document.whenToUse },
        invocation: skill.onDemand ? { modelInvocable: false, userInvocable: true } : document.invocation,
        ...project === undefined ? {} : { project },
      })
    }
    if (list.length === 0) return undefined
    const state = JSON.stringify([list, files.map(({ to, size, changed }) => [to, size, changed])])
    return { list, files, revision: createHash('sha256').update(state).digest('hex') }
  }

  private tooLarge(name: string): void {
    if (this.told.has(name)) return
    this.told.add(name)
    this.ctx.logger.warn(`the skill ${JSON.stringify(name)} is too large for the server and stays on this computer`)
  }

  private async read({ path }: LocalSkill): Promise<ReadSkill | undefined> {
    try {
      const single = (await stat(path)).isFile()
      if (single && !path.endsWith('.md')) return undefined
      const main = single ? path : join(path, 'SKILL.md')
      const document = parseSkillDocument(await readFile(main, 'utf8'))
      if (document === undefined) return undefined
      return { document, content: single ? [await entry(path, 'SKILL.md')] : await contentOf(path) }
    } catch {
      // Something other than a skill, or one that is being changed now, which the next look finds whole.
      return undefined
    }
  }
}

/**
 * List what the user has in the folders for the skills of every project.
 * @returns each folder or file that may be a skill.
 */
export async function userSkills(): Promise<LocalSkill[]> {
  const own = async (root: string, rank: number): Promise<LocalSkill[]> => {
    // A folder that does not exist yet has no skills.
    const names = await readdir(root).catch(() => [])
    return names.filter(name => name !== '.system' && !LEFT_OUT.test(name)).sort()
      .map(name => ({ path: join(root, name), rank, onDemand: false }))
  }
  return [...await own(dshHomePath('skills'), USER_RANKS.dsh), ...await own(join(resolveAgentsHome(), 'skills'), USER_RANKS.agents)]
}

async function entry(from: string, to: string): Promise<Entry> {
  const { size, mtimeMs } = await stat(from)
  return { from, to, size, changed: mtimeMs }
}

/** List the files of a skill, also those behind links, because the server has nothing that a link could lead to. */
async function contentOf(root: string): Promise<Entry[]> {
  const files: Entry[] = []
  const walk = async (folder: string, to: string, above: readonly string[]): Promise<void> => {
    const real = await realpath(folder)
    // A link to a folder that contains it would never end.
    if (above.includes(real)) return
    for (const name of (await readdir(folder)).sort()) {
      if (LEFT_OUT.test(name)) continue
      const from = join(folder, name)
      const info = await stat(from).catch(() => undefined)
      if (info?.isDirectory() === true) await walk(from, join(to, name), [...above, real])
      else if (info?.isFile() === true) files.push({ from, to: join(to, name), size: info.size, changed: info.mtimeMs })
      if (files.length > MAX_SKILL_FILES) return
    }
  }
  await walk(root, '', [])
  return files
}
