/** Keyless Desktop QA for a reasoning cutoff after a settled foreground command. */
import assert from 'node:assert/strict'

const task = 'Leia o resultado do comando local e resuma a execução. [QA-FG-EXIT]'
const output = 'fixture-shell-once-2037'
const answer = 'O comando terminou e retornou o resultado esperado.'
const commands = {
  bash: `printf '%s' '${output}'`,
  pwsh: `[Console]::Write('${output}')`,
}

/**
 * Build one paid test turn for the real Host and Desktop renderer.
 * @returns The loopback model handler and its renderer assertion.
 */
export function outputRecoveryFixture() {
  const calls = []
  return {
    model(input, recovery, chunk, finish, res) {
      if (!JSON.stringify(input.messages).includes('[QA-FG-EXIT]')) return false
      if (recovery) {
        calls.push({ stage: 'resumed', hasTools: Boolean(input.tools?.length), thinking: input.thinking?.type,
          usesConfirmedOutput: JSON.stringify(input.messages).includes(output) })
        finish(answer)
        return true
      }
      const shell = input.tools?.find(tool => Object.hasOwn(commands, tool.function?.name))?.function.name
      if (!shell) return false
      if (input.messages.some(message => message.role === 'tool' && JSON.stringify(message.content).includes(output))) {
        calls.push({ stage: 'cut' })
        chunk({ reasoning_content: 'Reasoning occupied all available output.' }, 'length', {
          prompt_tokens: 829280, completion_tokens: 8192, total_tokens: 837472,
          completion_tokens_details: { reasoning_tokens: 8192 },
        })
      } else {
        calls.push({ stage: 'command', shell })
        chunk({ tool_calls: [{
          index: 0, id: 'qa-shell-once', type: 'function', function: {
            name: shell, arguments: JSON.stringify({ description: 'Read the local fixture output', command: commands[shell] }),
          },
        }] }, 'tool_calls')
      }
      res.end('data: [DONE]\n\n')
      return true
    },
    async verify(page, composer) {
      await composer.fill(task)
      await composer.press('Enter')
      await page.getByText(answer, { exact: true }).waitFor({ timeout: 60_000 })
      assert.deepEqual(calls.map(call => call.stage), ['command', 'cut', 'resumed'])
      assert.deepEqual(calls[2], { stage: 'resumed', hasTools: false, thinking: 'disabled', usesConfirmedOutput: true })
      const notice = page.getByText(/^(Limite de tokens de sa.da atingido|Output token limit reached)$/i)
      assert.equal(await notice.count(), 0, 'The completed recovery left an output-limit warning visible')
      return { completed: true, shellExecutions: 1, stages: calls, userWarningVisible: false }
    },
  }
}
