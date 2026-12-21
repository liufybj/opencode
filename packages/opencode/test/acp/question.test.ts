import { afterEach, describe, expect, it } from "bun:test"
import type { AgentSideConnection } from "@agentclientprotocol/sdk"
import type { Event, OpencodeClient } from "@opencode-ai/sdk/v2"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { Effect, ManagedRuntime } from "effect"
import { ACPEvent } from "@/acp/event"
import { ACPSession } from "@/acp/session"

type QuestionEvent = Extract<Event, { type: "question.asked" }>
type SessionUpdateParams = Parameters<AgentSideConnection["sessionUpdate"]>[0]

function makeSessionService() {
  return ManagedRuntime.make(LayerNode.compile(ACPSession.node)).runSync(
    ACPSession.Service.use((service) => Effect.succeed(service)),
  )
}

function questionAsked(sessionID: string, id: string): QuestionEvent {
  return {
    id: `evt_${id}`,
    type: "question.asked",
    properties: {
      id,
      sessionID,
      questions: [
        {
          question: "是否覆盖已有文件？",
          header: "覆盖策略",
          options: [{ label: "覆盖", description: "替换现有文件", selected: true }],
          multiple: false,
          defaultValue: "覆盖",
          custom: true,
        },
      ] as unknown as QuestionEvent["properties"]["questions"],
    },
  } as QuestionEvent
}

function harness(extMethod?: AgentSideConnection["extMethod"]) {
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
          extMethod: (method: string, params: Record<string, unknown>) => {
            requests.push({ method, params })
            return extMethod(method, params)
          },
        }
      : {}),
  } as Pick<AgentSideConnection, "sessionUpdate"> & Partial<Pick<AgentSideConnection, "extMethod">>
  return { sdk, connection, session, replies, rejects, requests }
}

async function setup(h: ReturnType<typeof harness>, sessionId = "ses_q1") {
  await Effect.runPromise(h.session.create({ id: sessionId, cwd: "/workspace" }))
  return new ACPEvent.Subscription({ sdk: h.sdk, connection: h.connection, session: h.session })
}

afterEach(() => {})

describe("ACP question bridge", () => {
  it("forwards question.asked and replies with answers", async () => {
    const h = harness(async () => ({ outcome: "answered", answers: [["覆盖"]] }))
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_1"))
    for (let i = 0; i < 100 && h.replies.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    expect(h.requests[0]).toEqual({
      method: "session/request_question",
      params: {
        sessionId: "ses_q1",
        requestId: "que_1",
        questions: [questionAsked("ses_q1", "que_1").properties.questions[0]],
      },
    })
    expect(h.replies).toEqual([{ requestID: "que_1", answers: [["覆盖"]] }])
    sub.stop()
  })

  it("rejects question when client answers rejected", async () => {
    const h = harness(async () => ({ outcome: "rejected" }))
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_2"))
    for (let i = 0; i < 100 && h.rejects.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    expect(h.rejects).toEqual([{ requestID: "que_2" }])
    expect(h.replies).toEqual([])
    sub.stop()
  })

  it("rejects immediately when client has no extMethod", async () => {
    const h = harness(undefined)
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_q1", "que_3"))
    for (let i = 0; i < 100 && h.rejects.length === 0; i++) await new Promise((r) => setTimeout(r, 5))
    expect(h.rejects).toEqual([{ requestID: "que_3" }])
    sub.stop()
  })

  it("rejects unknown session question without calling client", async () => {
    const h = harness(async () => ({ outcome: "answered", answers: [["x"]] }))
    const sub = await setup(h)
    await sub.handle(questionAsked("ses_missing", "que_4"))
    expect(h.requests).toEqual([])
    expect(h.rejects).toEqual([])
    sub.stop()
  })
})
