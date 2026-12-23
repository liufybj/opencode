import { describe, expect, it } from "bun:test"
import type { AgentSideConnection } from "@agentclientprotocol/sdk"
import type { Event, OpencodeClient } from "@opencode-ai/sdk/v2"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, ManagedRuntime } from "effect"
import { ACPEvent } from "@/acp/event"
import { ACPSession } from "@/acp/session"

type QuestionEvent = Extract<Event, { type: "question.asked" }>
type SessionUpdateParams = Parameters<AgentSideConnection["sessionUpdate"]>[0]
type ExtMethodParams = Parameters<AgentSideConnection["extMethod"]>
type ExtMethodResult = Awaited<ReturnType<AgentSideConnection["extMethod"]>>

function makeSessionService() {
  return ManagedRuntime.make(LayerNode.compile(ACPSession.node)).runSync(
    ACPSession.Service.use((service) => Effect.succeed(service)),
  )
}

const pollUntil = async (check: () => boolean, message: string, timeoutMs = 500) => {
  const started = Date.now()
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error(message)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

function questionAsked(sessionID: string, id: string, data?: unknown): QuestionEvent {
  return {
    id: `evt_${id}`,
    type: "question.asked",
    properties: {
      id,
      sessionID,
      questions:
        (data === undefined
          ? [
              {
                question: "是否覆盖已有文件？",
                header: "覆盖策略",
                options: [{ label: "覆盖", description: "替换现有文件", selected: true }],
                multiple: false,
                defaultValue: "覆盖",
                custom: true,
              },
            ]
          : []) as unknown as QuestionEvent["properties"]["questions"],
      ...(data !== undefined ? { data } : {}),
    },
  } as QuestionEvent
}

function harness(extMethod?: (method: string, params: ExtMethodParams[1]) => Promise<ExtMethodResult>) {
  const replies: unknown[] = []
  const rejects: unknown[] = []
  const requests: Array<{ method: string; params: Record<string, unknown> }> = []
  const session = makeSessionService()
  const sdk = {
    question: {
      reply: (params: unknown) => {
        replies.push(params)
        return Promise.resolve({ data: true })
      },
      reject: (params: unknown) => {
        rejects.push(params)
        return Promise.resolve({ data: true })
      },
    },
  } as unknown as OpencodeClient
  const connection = {
    sessionUpdate: (_params: SessionUpdateParams) => Promise.resolve(),
    ...(extMethod
      ? {
          async extMethod(
            this: { requests: Array<{ method: string; params: Record<string, unknown> }> },
            method: string,
            params: Record<string, unknown>,
          ) {
            this.requests.push({ method, params })
            return extMethod(method, params)
          },
          requests,
        }
      : {}),
  } as Pick<AgentSideConnection, "sessionUpdate"> & Partial<Pick<AgentSideConnection, "extMethod">>
  return { sdk, connection, session, replies, rejects, requests }
}

async function setup(h: ReturnType<typeof harness>, sessionId = "ses_q1") {
  await Effect.runPromise(h.session.create({ id: sessionId, cwd: "/workspace" }))
  return new ACPEvent.Subscription({ sdk: h.sdk, connection: h.connection, session: h.session })
}

describe("ACP question bridge", () => {
  it("forwards question.asked and replies with answers", async () => {
    const h = harness(async () => ({ outcome: "answered", answers: [["覆盖"]] }))
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_1"))
    await pollUntil(() => h.replies.length === 1, "question was never replied")
    expect(h.requests[0]).toEqual({
      method: "session/request_question",
      params: {
        sessionId: "ses_q1",
        requestId: "que_1",
        questions: [questionAsked("ses_q1", "que_1").properties.questions[0]],
      },
    })
    expect(h.replies).toEqual([{ requestID: "que_1", answers: [["覆盖"]], directory: "/workspace" }])
    sub.stop()
  })

  it("forwards custom data and replies with the custom result", async () => {
    const data = { kind: "template-picker", items: [{ id: "tpl_1", name: "作品集" }] }
    const result = { templateId: "tpl_1" }
    const h = harness(async () => ({ outcome: "answered", result }))
    const sub = await setup(h, "ses_q2")
    await sub.handle(questionAsked("ses_q2", "que_custom", data))
    await pollUntil(() => h.replies.length === 1, "question was never replied")
    expect(h.requests[0]).toEqual({
      method: "session/request_question",
      params: {
        sessionId: "ses_q2",
        requestId: "que_custom",
        questions: [],
        data,
      },
    })
    expect(h.replies).toEqual([
      { requestID: "que_custom", answers: [], result, directory: "/workspace" },
    ])
    sub.stop()
  })

  it("rejects a custom data question answered without a result", async () => {
    const h = harness(async () => ({ outcome: "answered", answers: [] }))
    const sub = await setup(h, "ses_q3")
    await sub.handle(questionAsked("ses_q3", "que_custom_missing", { kind: "picker" }))
    await pollUntil(() => h.rejects.length === 1, "question was never rejected")
    expect(h.rejects).toEqual([{ requestID: "que_custom_missing", directory: "/workspace" }])
    expect(h.replies).toEqual([])
    sub.stop()
  })

  it("rejects question when client answers rejected", async () => {
    const h = harness(async () => ({ outcome: "rejected" }))
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_2"))
    await pollUntil(() => h.rejects.length === 1, "question was never rejected")
    expect(h.rejects).toEqual([{ requestID: "que_2", directory: "/workspace" }])
    expect(h.replies).toEqual([])
    sub.stop()
  })

  it("rejects immediately when client has no extMethod", async () => {
    const h = harness(undefined)
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_3"))
    await pollUntil(() => h.rejects.length === 1, "question was never rejected")
    expect(h.rejects).toEqual([{ requestID: "que_3", directory: "/workspace" }])
    sub.stop()
  })

  it("rejects question when client returns a falsy non-throwing result", async () => {
    const h = harness(async () => null as unknown as ExtMethodResult)
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_5"))
    await pollUntil(() => h.rejects.length === 1, "question was never rejected")
    expect(h.rejects).toEqual([{ requestID: "que_5", directory: "/workspace" }])
    expect(h.replies).toEqual([])
    sub.stop()
  })

  it("rejects exactly once when extMethod throws", async () => {
    const h = harness(async () => {
      throw new Error("bridge unavailable")
    })
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_6"))
    await pollUntil(() => h.rejects.length === 1, "question was never rejected")
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(h.rejects).toEqual([{ requestID: "que_6", directory: "/workspace" }])
    expect(h.replies).toEqual([])
    sub.stop()
  })

  it("rejects unknown session question without calling client", async () => {
    const h = harness(async () => ({ outcome: "answered", answers: [["x"]] }))
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_missing", "que_4"))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(h.requests).toEqual([])
    expect(h.replies).toEqual([])
    expect(h.rejects).toEqual([])
    sub.stop()
  })
})
