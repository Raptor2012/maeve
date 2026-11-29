// @effect-diagnostics globalFetch:off -- Runs in the plain Node voice engine process, outside Effect.

const ROUTE_PROMPT = `Classify a developer's spoken words for a voice assistant. A coding agent works in the developer's project: it changes code and files, runs tests, builds and git commands, investigates bugs, and answers questions about the project and about what it did.
Answer AGENT if the words ask for that kind of work, ask about the project, code, builds, tests or the agent, or reply to or follow up on the agent (for example "yes, go ahead", "commit that", "use the other branch").
Answer CHAT for greetings, thanks, small talk, jokes, stories, general knowledge, or questions about the assistant.
Answer with one word: AGENT or CHAT.`;

const AFTER_AGENT = "The assistant has just relayed this message from the coding agent:";

// Without the model, only words that name the work go to the agent.
const AGENT_WORDS =
  /\b(agent|code|tests?|build|compile|fix|bug|commit|push|branch|merge|deploy|file|function|refactor|error|PR|pull request|repo)\b/i;

function routeMessages(text: string, agentSaid: string | undefined) {
  const context = agentSaid ? `${AFTER_AGENT}\n"${agentSaid.slice(-600)}"\n\n` : "";
  return [
    { role: "system", content: ROUTE_PROMPT },
    { role: "user", content: `${context}Words: ${text}` },
  ];
}

/** Whether spoken words are for the coding agent rather than conversation with the assistant. */
export async function routeToAgent(
  text: string,
  serverUrl: string | undefined,
  agentSaid?: string,
): Promise<boolean> {
  if (!serverUrl) return AGENT_WORDS.test(text);
  try {
    const response = await fetch(`${serverUrl}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(3_000),
      body: JSON.stringify({
        messages: routeMessages(text, agentSaid),
        temperature: 0,
        max_tokens: 3,
        chat_template_kwargs: { enable_thinking: false },
      }),
    });
    if (!response.ok) return AGENT_WORDS.test(text);
    const body = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const answer = body.choices?.[0]?.message?.content ?? "";
    if (/AGENT/i.test(answer)) return true;
    if (/CHAT/i.test(answer)) return false;
    return AGENT_WORDS.test(text);
  } catch {
    return AGENT_WORDS.test(text);
  }
}
