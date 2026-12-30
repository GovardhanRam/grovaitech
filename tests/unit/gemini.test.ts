import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  Gemini,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_TIMEOUT_MS,
  extractConversationTextFromContents,
  getSimulatedResponse,
} from '@/lib/ai/gemini'
import { GoogleGenerativeAI } from '@google/generative-ai'

vi.mock('@google/generative-ai', () => {
  const mockGenerateContent = vi.fn()
  const mockEmbedContent = vi.fn()
  const mockGetGenerativeModel = vi.fn().mockImplementation(() => ({
    generateContent: mockGenerateContent,
    embedContent: mockEmbedContent,
  }))

  return {
    GoogleGenerativeAI: vi.fn().mockImplementation(() => ({
      getGenerativeModel: mockGetGenerativeModel,
    })),
  }
})

describe('lib/ai/gemini - Gemini Client & Runtime Hardening', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ─── 1. Content Formatting Helper ──────────────────────────────────────────
  describe('extractConversationTextFromContents()', () => {
    it('returns empty string for undefined or empty contents', () => {
      expect(extractConversationTextFromContents(undefined)).toBe('')
      expect(extractConversationTextFromContents([])).toBe('')
    })

    it('formats user and model turns into clean transcript text', () => {
      const contents = [
        {
          role: 'user' as const,
          parts: [{ text: 'Hello, looking for a 3 BHK villa in Tirupati' }],
        },
        {
          role: 'model' as const,
          parts: [{ text: 'Welcome! What is your budget range?' }],
        },
        {
          role: 'user' as const,
          parts: [{ text: 'My budget is 1.5 Cr and phone is 9876543210' }],
        },
      ]

      const formatted = extractConversationTextFromContents(contents)

      expect(formatted).toContain('Customer: Hello, looking for a 3 BHK villa in Tirupati')
      expect(formatted).toContain('Assistant: Welcome! What is your budget range?')
      expect(formatted).toContain('Customer: My budget is 1.5 Cr and phone is 9876543210')
    })

    it('formats function calls and function responses cleanly', () => {
      const contents = [
        {
          role: 'model' as const,
          parts: [{ functionCall: { name: 'create_lead', args: { name: 'Kavita', phone: '9876543210' } } }],
        },
        {
          role: 'function' as const,
          parts: [{ functionResponse: { name: 'create_lead', response: { leadId: 'lead_123', success: true } } }],
        },
      ]

      const formatted = extractConversationTextFromContents(contents as any)

      expect(formatted).toContain('[Action: create_lead({"name":"Kavita","phone":"9876543210"})]')
      expect(formatted).toContain('[Result: {"leadId":"lead_123","success":true}]')
    })
  })

  // ─── 2. Offline Simulation Fallback with Structured Contents ───────────────
  describe('Simulation Fallback with Structured Contents', () => {
    it('accurately parses conversation state and generates real estate response from structured contents', async () => {
      // Offline client (no API key)
      const offlineClient = new Gemini('')

      const contents = [
        {
          role: 'user' as const,
          parts: [{ text: 'My name is Suresh, phone 9123456789. Looking for 3 BHK villa in Tirupati with budget 1.8 Cr.' }],
        },
      ]

      const response = await offlineClient.generateContentWithTools({
        contents,
      })

      expect(response.text).toBeDefined()
      expect(response.text).toContain('Suresh')
      expect(response.text).toContain('3 BHK')
      expect(response.text).toContain('Tirupati')
      expect(response.text?.toLowerCase()).toContain('recorded')
      expect(response.text?.toLowerCase()).not.toMatch(/reserved|confirmed|scheduled|booked/)
      expect(response.functionCalls).toEqual([])
    })

    it('extracts site visit dates from structured multi-turn conversation in simulation mode', async () => {
      const offlineClient = new Gemini('')

      const contents = [
        {
          role: 'user' as const,
          parts: [{ text: 'Hello, I want to schedule a site visit this Saturday for 2 BHK apartment in Tirupati.' }],
        },
      ]

      const response = await offlineClient.generateContentWithTools({
        contents,
      })

      expect(response.text).toBeDefined()
      expect(response.text?.toLowerCase()).toContain('site visit')
      expect(response.text).toContain('Saturday')
      expect(response.text?.toLowerCase()).not.toMatch(/reserved|confirmed|scheduled|booked/)
    })
  })

  // ─── 3. Request Timeout Configuration ──────────────────────────────────────
  describe('Timeout Configuration Pass-Through', () => {
    it('uses DEFAULT_GEMINI_TIMEOUT_MS (15000ms) by default for live client calls', async () => {
      const liveClient = new Gemini('valid_test_api_key_12345')

      const mockModel = {
        generateContent: vi.fn().mockResolvedValue({
          response: Promise.resolve({
            text: () => 'Live response text',
            usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 15, totalTokenCount: 25 },
          }),
        }),
      }

      const mockGetGenerativeModel = vi.fn().mockReturnValue(mockModel)
      vi.mocked(GoogleGenerativeAI).mockImplementationOnce(() => ({
        getGenerativeModel: mockGetGenerativeModel,
      } as any))

      // Re-instantiate with mocked GoogleGenerativeAI
      const client = new Gemini('valid_test_api_key_12345')
      await client.generateText({ prompt: 'Hello world' })

      expect(mockGetGenerativeModel).toHaveBeenCalledWith(
        expect.objectContaining({ model: DEFAULT_GEMINI_MODEL }),
        expect.objectContaining({ timeout: DEFAULT_GEMINI_TIMEOUT_MS })
      )
    })

    it('accepts a custom timeoutMs override in generateText() and generateContentWithTools()', async () => {
      const mockModel = {
        generateContent: vi.fn().mockResolvedValue({
          response: Promise.resolve({
            text: () => 'Custom timeout response',
            candidates: [],
          }),
        }),
      }

      const mockGetGenerativeModel = vi.fn().mockReturnValue(mockModel)
      vi.mocked(GoogleGenerativeAI).mockImplementationOnce(() => ({
        getGenerativeModel: mockGetGenerativeModel,
      } as any))

      const client = new Gemini('valid_test_api_key_12345')
      await client.generateContentWithTools({
        prompt: 'Book visit',
        timeoutMs: 5000,
      })

      expect(mockGetGenerativeModel).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ timeout: 5000 })
      )
    })
  })

  // ─── 4. Persona Routing Guard: AI Appointment Booking vs Real Estate ───────
  describe('Persona Routing Guard (Clinic / Appointment Booking vs Real Estate)', () => {
    const clinicSystemPrompt = `You are GrovAI, an elite Medical & Dental Clinic AI Front-Desk Receptionist.
Your goal is to assist patients, answer inquiries regarding clinic hours/doctors, and book appointments using the 'book_clinic_appointment' tool.

**Clinic Information:**
- Hours: Mon - Sat: 9:00 AM - 6:00 PM (Closed Sundays)
- Doctors: Dr. Verma (General Dentistry), Dr. Reddy (Orthodontics)
- When patient provides name, phone, date, and time, invoke the 'book_clinic_appointment' tool.`

    const reSystemPrompt = `You are GrovAI, an elite AI Real Estate Lead Receptionist for Grovaitech Real Estate.`

    const legalSystemPrompt = `You are GrovAI, an elite Legal Intake & Conflict Resolution AI Specialist for law firms.`

    const salonSystemPrompt = `You are GrovAI, an elite Salon & Spa Front-Desk AI Receptionist.`

    const hvacSystemPrompt = `You are GrovAI, an elite AI Home Services Receptionist and Lead Recovery Coordinator for residential HVAC contractors.`

    it('A. initial dental appointment request asks for contact, date, and time', () => {
      const prompt = 'Customer: Hi, I want to book a dental consultation. I need an appointment with Dr. K. Dharma Reddy. What slots are available?'
      const res = getSimulatedResponse(prompt, clinicSystemPrompt)
      expect(res).toContain('appointment')
      expect(res.toLowerCase()).toMatch(/name|phone|date/)
      expect(res.toLowerCase()).not.toContain('property search')
      expect(res.toLowerCase()).not.toContain('villa')
    })

    it('B. user provides name ("i am james bond") -> remains in appointment context, no property search', () => {
      const multiTurnPrompt = [
        'Customer: Hi, I want to book a dental consultation. I need an appointment with Dr. K. Dharma Reddy. What slots are available?',
        'Assistant: Hello! I can certainly help you book an appointment at the clinic. Could you please tell me your full name, phone number, and preferred date/time?',
        'Customer: i am james bond',
      ].join('\n')

      const res = getSimulatedResponse(multiTurnPrompt, clinicSystemPrompt)
      expect(res.toLowerCase()).not.toContain('property search')
      expect(res.toLowerCase()).not.toContain('villa')
      expect(res.toLowerCase()).not.toContain('real estate')
      expect(res.toLowerCase()).not.toContain('budget')
      // Must stay in clinic/appointment context acknowledging name
      expect(res).toContain('James')
      expect(res.toLowerCase()).toMatch(/phone|date|appointment|consultation|clinic/)
    })

    it('C. user provides phone and appointment date -> records appointment, no property search', () => {
      const multiTurnPrompt = [
        'Customer: Hi, I want to book a dental consultation. I need an appointment with Dr. K. Dharma Reddy.',
        'Assistant: Hello! I can certainly help you book an appointment at the clinic. Could you please tell me your full name, phone number, and preferred date/time?',
        'Customer: My name is James Bond, phone 9876543210, tomorrow 10am',
      ].join('\n')

      const res = getSimulatedResponse(multiTurnPrompt, clinicSystemPrompt)
      expect(res.toLowerCase()).not.toContain('property search')
      expect(res.toLowerCase()).not.toContain('real estate')
      expect(res.toLowerCase()).not.toContain('villa')
      expect(res.toLowerCase()).toMatch(/appointment|medical|front-desk|slot|clinic/)
    })

    it('D. multi-turn structured contents extraction maintains clinic persona without property search fallback', async () => {
      const offlineClient = new Gemini('')
      const contents = [
        {
          role: 'user' as const,
          parts: [{ text: 'Hi, I want to book a dental consultation with Dr. Reddy' }],
        },
        {
          role: 'model' as const,
          parts: [{ text: 'Hello! I can certainly help you book an appointment at the clinic. Could you please tell me your full name, phone number, and preferred date/time?' }],
        },
        {
          role: 'user' as const,
          parts: [{ text: 'i am james bond' }],
        },
      ]

      const response = await offlineClient.generateContentWithTools({
        contents,
        systemInstruction: clinicSystemPrompt,
      })

      expect(response.text).toBeDefined()
      expect(response.text?.toLowerCase()).not.toContain('property search')
      expect(response.text?.toLowerCase()).not.toContain('real estate')
      expect(response.text?.toLowerCase()).not.toContain('villa')
      expect(response.text?.toLowerCase()).toMatch(/james|phone|date|appointment|consultation|clinic/)
    })

    it('E. Real Estate employee still receives its own correct context', () => {
      const rePrompt = 'Customer: Hello, looking for a 3 BHK villa in Tirupati with budget 1.5 Cr'
      const res = getSimulatedResponse(rePrompt, reSystemPrompt)
      expect(res.toLowerCase()).toMatch(/villa|3 bhk|tirupati|property|real estate|budget/)
      expect(res.toLowerCase()).not.toContain('clinic')
      expect(res.toLowerCase()).not.toContain('doctor')
    })

    it('F. other receptionist-style employees (legal, salon, hvac) maintain their own domain context', () => {
      // Legal Intake
      const legalRes = getSimulatedResponse('Customer: Hello, I need to consult a lawyer about a contract dispute.', legalSystemPrompt)
      expect(legalRes.toLowerCase()).not.toContain('property search')
      expect(legalRes.toLowerCase()).toMatch(/legal|law|inquiry|consult/)

      // Salon & Spa Receptionist
      const salonRes = getSimulatedResponse('Customer: Hello, I would like to book a haircut and facial.', salonSystemPrompt)
      expect(salonRes.toLowerCase()).not.toContain('property search')
      expect(salonRes.toLowerCase()).toMatch(/salon|spa|appointment|service/)

      // HVAC Receptionist
      const hvacRes = getSimulatedResponse('Customer: Hello, our AC is blowing warm air.', hvacSystemPrompt)
      expect(hvacRes.toLowerCase()).not.toContain('property search')
      expect(hvacRes.toLowerCase()).toMatch(/heating|cooling|home|service/)
    })
  })

  // ─── 5. AI Appointment Booking Urgent Medical & Emergency Guard ────────────
  describe('AI Appointment Booking: Urgent Medical Triage & State Guard', () => {
    const clinicSystemPrompt = `You are GrovAI, an elite Medical & Dental Clinic AI Front-Desk Receptionist.
Your goal is to assist patients, answer inquiries regarding clinic hours/doctors, and book appointments using the 'book_clinic_appointment' tool.

**Clinic Information:**
- Hours: Mon - Sat: 9:00 AM - 6:00 PM (Closed Sundays)
- Doctors: Dr. Verma (General Dentistry), Dr. Reddy (Orthodontics)
- When patient provides name, phone, date, and time, invoke the 'book_clinic_appointment' tool.`

    const turn1User = 'Customer: Hi, I want to book a dental consultation. I need an appointment with Dr. K. Dharma Reddy. What slots are available?'
    const turn1Reply = 'Assistant: Hello! I can certainly help you book an appointment at the clinic. Could you please tell me your full name, phone number, and preferred date/time?'
    const turn2User = 'Customer: i am james bond'
    const turn2Reply = 'Assistant: Thank you, James! Could you please share your contact phone number and preferred appointment date and time so our clinic team can schedule your consultation?'
    const turn3User = 'Customer: My phone is 9876543210 and tomorrow at 10am works.'
    const turn3Reply = 'Assistant: Thank you, James! I have recorded your clinic appointment request for Tomorrow. Our medical front-desk team will confirm your slot shortly on 9876543210. Is there anything specific you would like our doctor to prepare for your consultation?'

    it('1. normal booking flow progresses accurately', () => {
      const res = getSimulatedResponse(turn1User, clinicSystemPrompt)
      expect(res.toLowerCase()).toContain('appointment')
      expect(res.toLowerCase()).toMatch(/name|phone|date/)
      expect(res.toLowerCase()).not.toContain('property search')
    })

    it('2. name followed by phone/date records appointment details', () => {
      const prompt = [turn1User, turn1Reply, turn2User, turn2Reply, turn3User].join('\n')
      const res = getSimulatedResponse(prompt, clinicSystemPrompt)
      expect(res).toContain('James')
      expect(res).toContain('9876543210')
      expect(res.toLowerCase()).toContain('recorded your clinic appointment request')
      expect(res).toContain('Is there anything specific you would like our doctor to prepare for your consultation?')
    })

    it('3. emergency message after phone/date triggers urgent triage and does NOT repeat routine confirmation', () => {
      const turn4Emergency = 'Customer: I have severe bleeding and acute pain, can I get emergency advice or immediate attention?'
      const prompt = [turn1User, turn1Reply, turn2User, turn2Reply, turn3User, turn3Reply, turn4Emergency].join('\n')
      const res = getSimulatedResponse(prompt, clinicSystemPrompt)

      // Must NOT repeat routine confirmation or ask doctor preparation question again
      expect(res).not.toContain('I have recorded your clinic appointment request')
      expect(res).not.toContain('Is there anything specific you would like our doctor to prepare for your consultation?')

      // Must NOT claim unexecuted doctor alerts, flagging, or dispatch
      expect(res).not.toContain('flagged')
      expect(res).not.toContain('Dr. Verma and Dr. Reddy')

      // Must provide safety-first emergency guidance and truthful limitations
      expect(res).toContain('Urgent Medical Notice')
      expect(res).toContain('James')
      expect(res).toContain('cannot provide medical diagnoses or treatment instructions')
      expect(res).toContain('nor can I alert doctors or dispatch emergency services')
      expect(res).toContain('immediate professional medical care or visit the nearest hospital emergency room')
      expect(res).toContain('Standard clinic consultation hours are Monday to Saturday, 9:00 AM - 6:00 PM (Closed Sundays)')
      expect(res).toContain('routine appointments cannot substitute for emergency evaluation')
    })

    it('4. severe bleeding triggers immediate emergency notice without clinical diagnosis or false doctor alerts', () => {
      const prompt = 'Customer: I am bleeding heavily from my mouth after a dental extraction.'
      const res = getSimulatedResponse(prompt, clinicSystemPrompt)

      expect(res).toContain('Urgent Medical Notice')
      expect(res.toLowerCase()).toMatch(/emergency|emergency room/)
      expect(res).toContain('cannot provide medical diagnoses')
      expect(res).not.toContain('flagged')
      expect(res).not.toContain('Dr. Verma')
      expect(res.toLowerCase()).not.toContain('property search')
    })

    it('5. acute pain and swelling triggers urgent medical guidance and emergency contact advice', () => {
      const prompt = 'Customer: I have acute pain and significant jaw swelling, what should I do right now?'
      const res = getSimulatedResponse(prompt, clinicSystemPrompt)

      expect(res).toContain('Urgent Medical Notice')
      expect(res).toContain('nor can I alert doctors or dispatch emergency services')
      expect(res).toContain('cannot provide medical diagnoses')
      expect(res).not.toContain('flagged')
    })

    it('6. emergency message without prior booking provides safety triage instead of fake booking', () => {
      const prompt = 'Customer: Emergency! My tooth broke in an accident with heavy bleeding.'
      const res = getSimulatedResponse(prompt, clinicSystemPrompt)

      expect(res).toContain('Urgent Medical Notice')
      expect(res.toLowerCase()).toMatch(/emergency/)
      expect(res).not.toContain('I have recorded your clinic appointment request')
      expect(res).not.toContain('flagged')
    })

    it('7. non-emergency preparation details after phone/date are acknowledged with exact truthful phrasing without looping intake question', () => {
      const turn4Notes = 'Customer: Please note I need a root canal evaluation and I am allergic to penicillin.'
      const prompt = [turn1User, turn1Reply, turn2User, turn2Reply, turn3User, turn3Reply, turn4Notes].join('\n')
      const res = getSimulatedResponse(prompt, clinicSystemPrompt)

      // Exact approved phrasing
      expect(res).toBe('Thank you, James. I have noted your consultation preferences for the front-desk team to review before your appointment.')

      // Must NOT claim unverified file/database writes
      expect(res).not.toContain('consultation file')
      // Must not re-ask the exact same preparation prompt
      expect(res).not.toContain('Is there anything specific you would like our doctor to prepare for your consultation?')
    })

    it('8. real-estate employee continues to produce real-estate behavior without regression', () => {
      const rePrompt = 'Customer: Hello, looking for a 3 BHK villa in Tirupati with budget 1.5 Cr'
      const reSystemPrompt = 'You are GrovAI, an elite AI Real Estate Lead Receptionist for Grovaitech Real Estate.'
      const res = getSimulatedResponse(rePrompt, reSystemPrompt)

      expect(res.toLowerCase()).toMatch(/villa|3 bhk|tirupati|property|real estate|budget/)
      expect(res).not.toContain('Urgent Medical Notice')
      expect(res.toLowerCase()).not.toContain('clinic')
    })
  })

  // ─── 6. Phase 1A: Live-Mode Truthfulness Guard (throwOnError & metadata) ────
  describe('Phase 1A: Live-Mode Truthfulness Guard', () => {
    it('marks sandbox/offline generateContentWithTools responses as simulated with missing_api_key', async () => {
      const offlineClient = new Gemini('')
      const res = await offlineClient.generateContentWithTools({
        prompt: 'Hi, I need a dental appointment.',
      })

      expect(res.isSimulated).toBe(true)
      expect(res.simulationReason).toBe('missing_api_key')
      expect(res.functionCalls).toEqual([])
      expect(res.text).toBeTruthy()
    })

    it('throws from generateContentWithTools when throwOnError is true and API key is missing', async () => {
      const offlineClient = new Gemini('')

      await expect(
        offlineClient.generateContentWithTools({
          prompt: 'Hi, I need a dental appointment.',
          throwOnError: true,
        })
      ).rejects.toThrow(/GEMINI_API_KEY is missing or invalid/)
    })

    it('throws on upstream 429 rate limit / quota error in generateContentWithTools when throwOnError is true', async () => {
      const rateLimitErr = Object.assign(new Error('429 RESOURCE_EXHAUSTED'), { status: 429 })
      const mockModel = {
        generateContent: vi.fn().mockRejectedValueOnce(rateLimitErr),
      }
      vi.mocked(GoogleGenerativeAI).mockImplementationOnce(() => ({
        getGenerativeModel: vi.fn().mockReturnValue(mockModel),
      } as any))

      const client = new Gemini('valid_test_api_key_12345')
      await expect(
        client.generateContentWithTools({
          prompt: 'Book clinic appointment',
          throwOnError: true,
        })
      ).rejects.toThrow('429 RESOURCE_EXHAUSTED')
    })

    it('throws on timeout error in generateContentWithTools when throwOnError is true', async () => {
      const timeoutErr = new Error('Request timed out after 15000ms')
      const mockModel = {
        generateContent: vi.fn().mockRejectedValueOnce(timeoutErr),
      }
      vi.mocked(GoogleGenerativeAI).mockImplementationOnce(() => ({
        getGenerativeModel: vi.fn().mockReturnValue(mockModel),
      } as any))

      const client = new Gemini('valid_test_api_key_12345')
      await expect(
        client.generateContentWithTools({
          prompt: 'Schedule site visit',
          throwOnError: true,
        })
      ).rejects.toThrow('Request timed out after 15000ms')
    })

    it('preserves simulated fallback in generateContentWithTools when throwOnError is omitted and marks upstream_error', async () => {
      const mockModel = {
        generateContent: vi.fn().mockRejectedValueOnce(new Error('503 Service Unavailable')),
      }
      vi.mocked(GoogleGenerativeAI).mockImplementationOnce(() => ({
        getGenerativeModel: vi.fn().mockReturnValue(mockModel),
      } as any))

      const client = new Gemini('valid_test_api_key_12345')
      const res = await client.generateContentWithTools({
        prompt: 'Hi, I need a dental appointment.',
      })

      expect(res.isSimulated).toBe(true)
      expect(res.simulationReason).toBe('upstream_error')
      expect(res.functionCalls).toEqual([])
      expect(res.text).toBeTruthy()
    })

    it('marks live generateText and generateContentWithTools responses with isSimulated: false', async () => {
      const mockModel = {
        generateContent: vi.fn()
          .mockResolvedValueOnce({
            response: Promise.resolve({
              text: () => 'Real text response',
              usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 4, totalTokenCount: 9 },
            }),
          })
          .mockResolvedValueOnce({
            response: Promise.resolve({
              text: () => 'Real tool response',
              candidates: [],
            }),
          }),
      }
      vi.mocked(GoogleGenerativeAI).mockImplementationOnce(() => ({
        getGenerativeModel: vi.fn().mockReturnValue(mockModel),
      } as any))

      const client = new Gemini('valid_test_api_key_12345')
      const textRes = await client.generateText({ prompt: 'Hello' })
      const toolRes = await client.generateContentWithTools({ prompt: 'Hello' })

      expect(textRes.isSimulated).toBe(false)
      expect(toolRes.isSimulated).toBe(false)
    })

    it('marks sandbox generateText responses as simulated with missing_api_key or upstream_error', async () => {
      const offlineClient = new Gemini('')
      const missingKeyRes = await offlineClient.generateText({ prompt: 'Hello' })
      expect(missingKeyRes.isSimulated).toBe(true)
      expect(missingKeyRes.simulationReason).toBe('missing_api_key')

      const mockModel = {
        generateContent: vi.fn().mockRejectedValueOnce(new Error('429 Too Many Requests')),
      }
      vi.mocked(GoogleGenerativeAI).mockImplementationOnce(() => ({
        getGenerativeModel: vi.fn().mockReturnValue(mockModel),
      } as any))

      const liveClient = new Gemini('valid_test_api_key_12345')
      const errorRes = await liveClient.generateText({ prompt: 'Hello' })
      expect(errorRes.isSimulated).toBe(true)
      expect(errorRes.simulationReason).toBe('upstream_error')
    })

    it('resolves API key cleanly for omitted, undefined, explicit empty string, and explicit key', () => {
      const originalKey = process.env.GEMINI_API_KEY
      process.env.GEMINI_API_KEY = 'env_test_api_key_999'

      try {
        const omittedClient = new Gemini()
        expect(omittedClient.isAvailable()).toBe(true)
        expect(GoogleGenerativeAI).toHaveBeenLastCalledWith('env_test_api_key_999')

        const undefinedClient = new Gemini(undefined)
        expect(undefinedClient.isAvailable()).toBe(true)
        expect(GoogleGenerativeAI).toHaveBeenLastCalledWith('env_test_api_key_999')

        const callCountBeforeEmpty = vi.mocked(GoogleGenerativeAI).mock.calls.length
        const emptyClient = new Gemini('')
        expect(emptyClient.isAvailable()).toBe(false)
        expect(vi.mocked(GoogleGenerativeAI).mock.calls.length).toBe(callCountBeforeEmpty)

        const explicitClient = new Gemini('explicit_test_api_key_123')
        expect(explicitClient.isAvailable()).toBe(true)
        expect(GoogleGenerativeAI).toHaveBeenLastCalledWith('explicit_test_api_key_123')
      } finally {
        if (originalKey === undefined) {
          delete process.env.GEMINI_API_KEY
        } else {
          process.env.GEMINI_API_KEY = originalKey
        }
      }
    })
  })
})
