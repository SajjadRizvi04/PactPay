import { GoogleGenAI } from '@google/genai'
import config from '../../config/index.js'

const ai = new GoogleGenAI({ apiKey: config.GEMINI_API_KEY })

const REQUEST_TIMEOUT_MS = 60_000

// A hung request must not freeze the whole dispute sweep
export const withTimeout = (promise, ms) => {
    let timer
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('AI request timed out')), ms)
    })
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer))
}

// Returns raw text. Parsing and validation happen in dispute.rules.js.
export const requestProposal = async (prompt) => {
    const response = await withTimeout(
        ai.models.generateContent({
            model: config.DISPUTE_AI_MODEL,
            contents: prompt,
            config: { temperature: 0, responseMimeType: 'application/json' }
        }),
        REQUEST_TIMEOUT_MS
    )
    return response.text
}