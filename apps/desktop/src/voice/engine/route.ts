// oxlint-disable effecttsgo/global-fetch -- Runs in the plain Node voice engine process, outside Effect.

const ROUTE_PROMPT = `Classify a developer's spoken words for a voice assistant. Behind the assistant, an agent runs the T3 Code app for the developer: it starts, reads and messages threads, answers approvals, opens screens and settings, hands tasks to other AI models (Claude, GPT, Gemini, Codex), checks what the coding agents are doing, and does work in the developer's projects (code, files, tests, builds, git, bugs).
Answer AGENT if the words ask for any of that, ask about the project, code, threads, agents, models, approvals, settings or what is happening in T3 Code, or reply to or follow up on the agent (for example "yes, go ahead", "approve it", "tell it to use the other branch", "show me that thread").
Answer CHAT for greetings, thanks, small talk, jokes, stories, general knowledge, or questions about the assistant herself.
Answer with one word: AGENT or CHAT.`;

const AFTER_AGENT = "The assistant has just relayed this message from the coding agent:";

// Without the model, only words that name the work go to the agent.
const AGENT_WORDS =
  /\b(agent|threads?|projects?|approve|deny|code|tests?|build|compile|fix|bug|commit|push|branch|merge|deploy|file|function|refactor|error|PR|pull request|repo)\b/i;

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
