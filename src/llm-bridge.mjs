/**
 * Optional BYO-LLM Conversational Empathy Bridge (Gemini / OpenAI)
 * STRICT SAFETY ARCHITECTURE:
 *  - Life-safety 999 emergencies NEVER call any external LLM (<5ms deterministic hard gate!).
 *  - For non-emergency Cap. 123/344/572/618 calls, when `GEMINI_API_KEY` or `OPENAI_API_KEY`
 *    is configured, enhances the deterministic triage reply with warm, natural elderly-friendly
 *    Cantonese or English phrasing strictly grounded in the verified ticket ID & statutory SLA.
 *  - Falls back instantly to deterministic replies with zero network latency when no key is set.
 */

export function buildGroundedSystemPrompt(ticket) {
  return (
    'You are CivicVoice HK, a warm, patient Hong Kong elderly building-safety phone concierge. ' +
    'Speak concisely in 2 short sentences (under 60 words) suitable for phone TTS. ' +
    'NEVER invent ticket numbers, SLAs, or ordinances. You MUST cite these exact verified facts:\n' +
    `- Ticket ID: ${ticket.id}\n` +
    `- Category: ${ticket.category}\n` +
    `- SLA: ${ticket.slaHours} hours\n` +
    `- Statutory Reference: ${ticket.statutoryRef}\n` +
    `- Language: ${ticket.lang === 'zh-HK' ? 'Natural warm Cantonese (Hong Kong Traditional Chinese)' : 'Warm clear English'}`
  );
}

export async function enhanceReplyWithByoLlm({
  utterance,
  triageResult,
  geminiKey = process.env.GEMINI_API_KEY,
  openaiKey = process.env.OPENAI_API_KEY,
} = {}) {
  // HARD SAFETY RULE: 999 emergencies NEVER wait for or trust an LLM!
  if (!triageResult || triageResult.action === 'escalate_999') {
    return { reply: triageResult?.reply || '', llmProvider: 'deterministic_999_hard_gate' };
  }

  const sysPrompt = buildGroundedSystemPrompt(triageResult.ticket);

  if (geminiKey) {
    try {
      const model = process.env.GEMINI_MODEL || 'gemini-2.5-flash';
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(geminiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: sysPrompt }] },
          contents: [{ role: 'user', parts: [{ text: String(utterance || '') }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 140 },
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = data?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (text && text.includes(triageResult.ticket.id)) {
          return { reply: text, llmProvider: `gemini:${model}` };
        }
      }
    } catch {
      // Safe deterministic fallback below
    }
  }

  if (openaiKey) {
    try {
      const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
      const res = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${openaiKey}` },
        body: JSON.stringify({
          model,
          temperature: 0.3,
          max_tokens: 140,
          messages: [
            { role: 'system', content: sysPrompt },
            { role: 'user', content: String(utterance || '') },
          ],
        }),
      });
      if (res.ok) {
        const data = await res.json();
        const text = data?.choices?.[0]?.message?.content?.trim();
        if (text && text.includes(triageResult.ticket.id)) {
          return { reply: text, llmProvider: `openai:${model}` };
        }
      }
    } catch {
      // Safe deterministic fallback below
    }
  }

  return { reply: triageResult.reply, llmProvider: 'deterministic_offline' };
}
