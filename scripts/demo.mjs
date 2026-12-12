// The demo always uses the synthetic catalog, even in a configured checkout.
process.env.DEMO_PUBLIC = "true";
process.env.AGENT_LLM_ENABLED = "false";
process.env.AGENT_TRACE_ENABLED = "false";
process.env.HOST = "127.0.0.1";
await import("../dist/apps/api/main.js");
