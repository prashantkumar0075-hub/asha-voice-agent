require('fs').existsSync('.env') && process.loadEnvFile?.('.env');

const env = process.env;
const config = {
  port: Number(env.PORT || 8080),
  publicBaseUrl: (env.PUBLIC_BASE_URL || '').replace(/\/$/, ''),
  llm: {
    apiKey: env.LLM_API_KEY || '',
    baseURL: env.LLM_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/',
    model: env.LLM_MODEL || 'gemini-2.5-flash',
    reasoningEffort: env.LLM_REASONING_EFFORT ?? 'none',
    temperature: Number(env.LLM_TEMPERATURE || 0.3),
  },
  twilio: {
    accountSid: env.TWILIO_ACCOUNT_SID || '',
    authToken: env.TWILIO_AUTH_TOKEN || '',
    phoneNumber: env.TWILIO_PHONE_NUMBER || '',
    validateSignature: env.TWILIO_VALIDATE_SIGNATURE !== 'false',
  },
  smsEnabled: env.SMS_CONFIRMATIONS === 'true',
  humanAgentNumber: env.HUMAN_AGENT_NUMBER || '',
  demoPasscode: env.DEMO_PASSCODE || '',
  dashboardKey: env.DASHBOARD_KEY || '',
};

module.exports = config;
