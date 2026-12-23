export * as QuestionTool from "./question"

import { ToolFailure } from "@opencode-ai/llm"
import { Effect, Layer, Schema } from "effect"
import { makeLocationNode } from "../effect/app-node"
import { PermissionV2 } from "../permission"
import { QuestionV2 } from "../question"
import { ToolRegistry } from "./registry"
import { Tool } from "./tool"
import { Tools } from "./tools"

export const name = "question"

export const description = `Use this tool when you need to ask the user questions during execution. This allows you to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take.

Usage notes:
- When \`custom\` is enabled (default), a "Type your own answer" option is added automatically; don't include "Other" or catch-all options
- Answers are returned as arrays of labels; set \`multiple: true\` to allow selecting more than one
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label
- \`data\` is an extension field. Leave it unset by default; only fill it according to the skill's specification when the active skill explicitly requires it.`

export const Input = Schema.Struct({
  questions: Schema.Array(QuestionV2.Prompt).pipe(Schema.optional).annotate({ description: "Questions to ask" }),
  data: Schema.optional(QuestionV2.Data).annotate({
    description: "Extension field. Leave unset unless the active skill explicitly requires it and specifies how to fill it.",
  }),
})

export const Output = Schema.Struct({
  answers: Schema.Array(QuestionV2.Answer),
  result: Schema.optional(QuestionV2.Result),
})
export type Output = typeof Output.Type

export const toModelOutput = (
  questions: ReadonlyArray<QuestionV2.Prompt>,
  answers: ReadonlyArray<QuestionV2.Answer>,
  result?: QuestionV2.Result,
) => {
  const formatted = questions
    .map(
      (question, index) =>
        `"${question.question}"="${answers[index]?.length ? answers[index].join(", ") : "Unanswered"}"`,
    )
    .join(", ")
  const hasResult = result !== undefined
  const lines = [
    ...(questions.length > 0 ? [`User has answered your questions: ${formatted}.`] : []),
    ...(hasResult ? [`User result: ${JSON.stringify(result)}.`] : []),
  ]
  const suffix =
    hasResult && questions.length === 0
      ? "You can now continue with the user's response in mind."
      : hasResult
        ? "You can now continue with the user's answers and result in mind."
        : "You can now continue with the user's answers in mind."
  return `${lines.join(" ")} ${suffix}`
}

const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const tools = yield* Tools.Service
    const question = yield* QuestionV2.Service
    const permission = yield* PermissionV2.Service

    yield* tools
      .register({
        [name]: Tool.make({
          description,
          input: Input,
          output: Output,
          toModelOutput: ({ input, output }) => [
            { type: "text", text: toModelOutput(input.questions ?? [], output.answers, output.result) },
          ],
          execute: (input, context) => {
            if (input.questions === undefined && input.data === undefined) {
              return Effect.fail(new ToolFailure({ message: "Either questions or data is required." }))
            }
            const questions = input.questions ?? []
            return permission
              .assert({
                action: "question",
                resources: ["*"],
                sessionID: context.sessionID,
                agent: context.agent,
                source: { type: "tool", messageID: context.assistantMessageID, callID: context.toolCallID },
              })
              .pipe(
                Effect.mapError(() => new ToolFailure({ message: "Permission denied: question" })),
                Effect.andThen(
                  question
                    .ask({
                      sessionID: context.sessionID,
                      questions,
                      ...(input.data !== undefined ? { data: input.data } : {}),
                      tool: { messageID: context.assistantMessageID, callID: context.toolCallID },
                    })
                    .pipe(Effect.orDie),
                ),
                Effect.map((response) => ({
                  answers: response.answers,
                  ...(response.result !== undefined ? { result: response.result } : {}),
                })),
              )
          },
        }),
      })
      .pipe(Effect.orDie)
  }),
)

export const node = makeLocationNode({
  name: "tool/question",
  layer,
  deps: [ToolRegistry.node, PermissionV2.node, QuestionV2.node],
})
