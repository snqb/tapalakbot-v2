import { reportedCost } from '../commerce/usage'
import type { Question } from './questions'
import { SelectionUnavailable } from './transport'

export type Answer = { choice: string; confidence: number }
export type ValidatedResponse = { answers: Record<string, Answer>; cost?: number }
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const number01 = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1

export function validateResponse(response: unknown, questions: Record<string, Question>): ValidatedResponse {
  if (!object(response) || typeof response.model !== 'string' || !response.model.trim() || !object(response.answers)) {
    throw new SelectionUnavailable('Jev response is malformed')
  }
  const requested = Object.keys(questions)
  const actual = Object.keys(response.answers)
  if (actual.length !== requested.length || requested.some(key => !Object.hasOwn(response.answers as object, key))) {
    throw new SelectionUnavailable('Jev response has incomplete or foreign question keys')
  }
  const answers: Record<string, Answer> = {}
  for (const key of requested) {
    const answer = response.answers[key]
    const question = questions[key]!
    if (!object(answer) || answer.type !== 'choice' || typeof answer.choice !== 'string' || !Object.hasOwn(question.criteria, answer.choice) || !number01(answer.confidence) || !object(answer.probabilities)) {
      throw new SelectionUnavailable('Jev choice is malformed')
    }
    const expected = Object.keys(question.criteria)
    const probabilities = answer.probabilities
    const keys = Object.keys(probabilities)
    if (keys.length !== expected.length || expected.some(k => !Object.hasOwn(probabilities, k)) || !keys.every(k => number01(probabilities[k]))) {
      throw new SelectionUnavailable('Jev probabilities do not match choices')
    }
    const sum = keys.reduce((total, k) => total + (probabilities[k] as number), 0)
    if (sum < 0.98 || sum > 1.02) throw new SelectionUnavailable('Jev probabilities do not sum to one')
    answers[key] = { choice: answer.choice, confidence: answer.confidence }
  }
  const cost = reportedCost(response)
  return { answers, ...(cost == null ? {} : { cost }) }
}
