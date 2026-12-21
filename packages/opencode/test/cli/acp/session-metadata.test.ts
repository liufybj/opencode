import { describe, expect } from "bun:test"
import type { ListSessionsResponse, NewSessionResponse } from "@agentclientprotocol/sdk"
import { Effect } from "effect"
import { cliIt } from "../../lib/cli-process"
import { expectOk } from "./acp-test-client"
import { createAcpClient, expectErrorCode, initialize, verifierConfig } from "./helpers"

describe("opencode acp session metadata subprocess", () => {
  cliIt.live(
    "creates, reads, updates, merges, and lists session metadata",
    ({ home, llm, opencode }) =>
      Effect.gen(function* () {
        const acp = yield* createAcpClient(
          { opencode },
          { OPENCODE_CONFIG_CONTENT: JSON.stringify(verifierConfig(llm.url)) },
        )
        yield* initialize(acp)
        const created = expectOk(
          yield* acp.request<NewSessionResponse>("session/new", {
            cwd: home,
            mcpServers: [],
            _meta: { metadata: { "msea:userId": "u-1", "msea:isUseV2": true } },
          }),
        )
        expect(created._meta).toEqual({
          metadata: { "msea:userId": "u-1", "msea:isUseV2": true },
        })

        const read = expectOk(
          yield* acp.request<{ metadata: Record<string, unknown> }>("session/get_metadata", {
            sessionId: created.sessionId,
          }),
        )
        expect(read).toEqual({ metadata: { "msea:userId": "u-1", "msea:isUseV2": true } })

        const updated = expectOk(
          yield* acp.request<{ metadata: Record<string, unknown> }>("session/update_metadata", {
            sessionId: created.sessionId,
            metadata: { "msea:userId": "u-2", "msea:traceId": "trace-1" },
          }),
        )
        expect(updated).toEqual({
          metadata: { "msea:userId": "u-2", "msea:isUseV2": true, "msea:traceId": "trace-1" },
        })

        const loaded = expectOk(
          yield* acp.request<NewSessionResponse>("session/load", {
            cwd: home,
            sessionId: created.sessionId,
            mcpServers: [],
            _meta: { metadata: { "msea:traceId": "trace-2" } },
          }),
        )
        expect(loaded._meta).toEqual({
          metadata: { "msea:userId": "u-2", "msea:isUseV2": true, "msea:traceId": "trace-2" },
        })

        const listed = expectOk(yield* acp.request<ListSessionsResponse>("session/list", { cwd: home }))
        expect(listed.sessions.find((item) => item.sessionId === created.sessionId)?._meta).toEqual({
          metadata: { "msea:userId": "u-2", "msea:isUseV2": true, "msea:traceId": "trace-2" },
        })
      }),
    60_000,
  )

  cliIt.live(
    "rejects unknown extension methods",
    ({ opencode }) =>
      Effect.gen(function* () {
        const acp = yield* createAcpClient({ opencode })
        yield* initialize(acp)
        const response = yield* acp.request("session/unknown_metadata_method", { sessionId: "missing" })
        expectErrorCode(response.error, -32601)
      }),
    60_000,
  )
})
