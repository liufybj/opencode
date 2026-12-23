import type { AgentSideConnection } from "@agentclientprotocol/sdk"
import type { Event, OpencodeClient } from "@opencode-ai/sdk/v2"
import { Effect } from "effect"
import type { ACPSession } from "./session"

type QuestionEvent = Extract<Event, { type: "question.asked" }>
type Connection = Partial<Pick<AgentSideConnection, "extMethod">>

export class Handler {
  private readonly queues = new Map<string, Promise<void>>()

  constructor(
    private readonly input: {
      sdk: OpencodeClient
      connection: Connection
      session: ACPSession.Interface
    },
  ) {}

  handle(event: QuestionEvent) {
    const request = event.properties
    const previous = this.queues.get(request.sessionID) ?? Promise.resolve()
    const next = previous
      .then(() => this.process(request))
      .catch(() => {})
      .finally(() => {
        if (this.queues.get(request.sessionID) === next) this.queues.delete(request.sessionID)
      })
    this.queues.set(request.sessionID, next)
  }

  private async process(request: QuestionEvent["properties"]) {
    const session = await Effect.runPromise(this.input.session.tryGet(request.sessionID))
    if (!session) return
    const connection = this.input.connection
    if (!connection.extMethod) {
      await this.reject(request.id, session.cwd)
      return
    }
    const params: Record<string, unknown> = {
      sessionId: request.sessionID,
      requestId: request.id,
      questions: request.questions,
    }
    if (request.data !== undefined) params.data = request.data
    if (request.tool) params.tool = request.tool
    let result: unknown
    try {
      result = await connection.extMethod("session/request_question", params)
    } catch {
      await this.reject(request.id, session.cwd)
      return
    }
    if (validReply(result, request)) {
      await this.input.sdk.question.reply({
        requestID: request.id,
        answers: result.answers ?? [],
        directory: session.cwd,
        ...(result.result !== undefined ? { result: result.result } : {}),
      })
      return
    }
    await this.reject(request.id, session.cwd)
  }

  private async reject(requestID: string, directory: string) {
    await this.input.sdk.question.reject({ requestID, directory }).catch(() => {})
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null
}

function validAnswers(value: unknown, count: number): value is string[][] {
  if (!Array.isArray(value) || value.length !== count) return false
  return value.every((item) => Array.isArray(item) && item.every((entry) => typeof entry === "string"))
}

function validReply(
  value: unknown,
  request: QuestionEvent["properties"],
): value is { outcome: "answered"; answers?: string[][]; result?: unknown } {
  if (!isRecord(value) || value.outcome !== "answered") return false
  const hasResult = resultPresent(value)
  if (request.questions.length === 0) {
    if (!hasResult) return false
    return value.answers === undefined || validAnswers(value.answers, 0)
  }
  return validAnswers(value.answers, request.questions.length)
}

function resultPresent(value: Record<string, unknown>): boolean {
  return Object.prototype.hasOwnProperty.call(value, "result") && value.result !== undefined
}

export * as ACPQuestion from "./question"
