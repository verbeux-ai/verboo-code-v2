/** Collect scheduling decisions without arming a task. */
import type { Agent } from '@deepseek-ai/dsh-agent'
import { UserQuestionError } from '@deepseek-ai/dsh-user-questions'
import type { PresentedQuestionItem } from '@deepseek-ai/dsh-user-questions/types'

const choiceSchema = {
  type: 'object',
  additionalProperties: false,
  properties: {
    label: { type: 'string', required: true, description: 'Short answer in the user’s language.' },
    description: { type: 'string', description: 'A brief reason or practical consequence.' },
  },
} as const

/** Questions for material gaps the agent cannot resolve from confirmed information. */
export const clarificationParameters = {
  title: { type: 'string', required: true, description: 'Short automation name in the user’s language.' },
  questions: {
    type: 'array', required: true,
    description: 'One to four independent questions. Ask about missing decisions only. Destination is chosen during creation.',
    items: {
      type: 'object', additionalProperties: false,
      properties: {
        id: { type: 'string', required: true, description: 'Distinct key, such as time, sources, frequency, or output.' },
        question: { type: 'string', required: true, description: 'One concise question in the user’s language.' },
        recommendation: {
          ...choiceSchema,
          required: true,
          description: 'The suggested answer, with a brief reason. It needs the user’s confirmation.',
          properties: {
            ...choiceSchema.properties,
            description: { ...choiceSchema.properties.description, required: true },
          },
        },
        alternatives: {
          type: 'array', required: true, items: choiceSchema,
          description: 'Up to two distinct, feasible alternatives.',
        },
        allow_manual: {
          type: 'boolean', required: true,
          description: 'True for open inputs such as a clock time or a project path. False for a complete set of supported choices.',
        },
      },
    },
  },
} as const

/** Clarification and cancellation carry no task identity because they never save. */
export const clarificationOutput = {
  oneOf: [
    {
      type: 'object', additionalProperties: false,
      properties: {
        answers: {
          type: 'array', required: true,
          items: {
            type: 'object', additionalProperties: false,
            properties: {
              id: { type: 'string', required: true },
              value: { type: 'string', required: true },
            },
          },
        },
      },
    },
    {
      type: 'object', additionalProperties: false,
      properties: {
        code: {
          type: 'string', required: true,
          enum: ['invalid_questions', 'details_required', 'creation_cancelled', 'subagent_session', 'internal_error'],
        },
        message: { type: 'string', required: true },
      },
    },
  ],
} as const

const detailsRequired = {
  code: 'details_required', message: 'No complete answer was confirmed. No scheduled task was created.',
} as const

type Choice = { label: string; description?: string }
type Question = {
  id: string
  question: string
  recommendation: Choice & { description: string }
  alternatives: Choice[]
  allow_manual: boolean
}
type ClarificationOutcome = { answers: { id: string; value: string }[] }
  | { code: 'invalid_questions' | 'details_required' | 'creation_cancelled'; message: string }

/**
 * Ask about the proposed task without writing a Schedule record.
 * @param agent - Calling Agent that owns the conversation.
 * @param title - Proposed task name shown above each question.
 * @param questions - Unresolved decisions and their offered choices.
 * @param signal - Lifetime of the request for answers.
 * @returns Confirmed answers or a reason the questions did not settle successfully.
 */
export async function clarifySchedule(
  agent: Agent, title: string, questions: Question[], signal: AbortSignal,
): Promise<ClarificationOutcome> {
  const items = questions.map(question => ({
    id: question.id.trim(),
    header: title.trim(),
    question: question.question.trim(),
    answerRequired: true,
    ...question.allow_manual ? {} : { choiceOnly: true as const },
    options: [{ ...question.recommendation, recommended: true as const }, ...question.alternatives]
      .map(option => ({ ...option, label: option.label.trim() })),
  } satisfies PresentedQuestionItem))
  if (items.length === 0 || items.length > 4 || new Set(items.map(item => item.id)).size !== items.length
    || questions.some(question => question.recommendation.description.trim() === '')
    || items.some((item) => {
      const labels = item.options.map(option => option.label)
      return item.id === '' || item.id === 'destination' || item.question === '' || labels.length > 3
        || labels.includes('') || new Set(labels).size !== labels.length
        || (item.choiceOnly === true && labels.length < 2)
    })) {
    return {
      code: 'invalid_questions' as const,
      message: 'Provide distinct questions and choices. A fixed-choice question needs at least two choices.',
    }
  }

  try {
    const result = await agent.ctx.get('userQuestions')?.ask({ agent, signal, questions: items })
    if (result?.answers.length !== items.length) return detailsRequired
    const answers = []
    for (const item of items) {
      const answer = result.answers.find(value => value.id === item.id)
      const custom = answer?.custom?.trim()
      const selected = item.options.find(option => option.label === answer?.selected[0])
      if (answer?.selected.length === 0 && custom && item.choiceOnly !== true) {
        answers.push({ id: item.id, value: custom })
      } else if (answer?.selected.length === 1 && answer.custom === undefined && selected !== undefined) {
        answers.push({ id: item.id, value: selected.label })
      } else {
        return detailsRequired
      }
    }
    return { answers }
  } catch (error: unknown) {
    if (!(error instanceof UserQuestionError)) throw error
    if (error.code === 'ASK_CANCELLED') {
      return { code: 'creation_cancelled' as const, message: 'The user cancelled creation of the scheduled task.' }
    }
    if (error.code === 'NO_PROVIDER') return detailsRequired
    throw error
  }
}
