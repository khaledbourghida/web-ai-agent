<p align="center">
  <img src="docs/banner.svg" alt="Specter Banner" width="100%" />
</p>

<p align="center">
  <strong>The ghost that watches your app and finds bugs.</strong><br/>
  <sub>Multi-Agent, Self-Healing UI Testing — Powered by Local & Cloud LLMs</sub>
</p>

<p align="center">
  Describe what to test in plain English. A pipeline of AI agents will analyze your source code,<br/>
  navigate the browser, write the test, execute it, and self-heal broken selectors — automatically.
</p>

<p align="center">
  <img src="docs/logo.png" alt="Specter Banner" width="50%" />
</p>

<p align="center">
  <a href="#-quick-start">Quick Start</a> •
  <a href="#-how-it-works">Architecture</a> •
  <a href="#-killer-features">Features</a> •
  <a href="#%EF%B8%8F-configuration">Configuration</a> •
  <a href="#-contributing">Contributing</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License" />
  <img src="https://img.shields.io/badge/Playwright-1.58-45ba4b.svg?logo=playwright" alt="Playwright" />
  <img src="https://img.shields.io/badge/Electron-35-47848f.svg?logo=electron" alt="Electron" />
  <img src="https://img.shields.io/badge/LLMs-Gemini%20|%20GPT%20|%20Claude%20|%20Ollama-purple.svg" alt="LLMs" />
  <img src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg" alt="PRs Welcome" />
</p>

---

## 🎬 Demo

<!-- Replace with your actual demo GIF/video -->
![demo](docs/demo.gif)

---

## 🛑 The Problem

**Traditional UI testing is broken:**

| Approach | What goes wrong |
|---|---|
| **Manual Playwright/Cypress** | Selectors break every sprint. Maintenance eats 40%+ of QA time. |
| **Record & Playback** | Generates brittle, unmaintainable scripts that snap on the first UI change. |
| **Single-prompt AI** | Dumping the entire DOM into GPT-4 for every click is slow, expensive, and hallucinates selectors. |

You need something smarter. A system where **specialized agents** each handle what they're best at, where selectors **heal themselves**, and where you can run cheap local models for simple tasks and reserve expensive cloud APIs for the hard ones.

**That's Specter.** It silently watches your app, learns how it works, and catches the bugs you'd miss.

---

## ✨ Killer Features

### 🧠 Self-Healing Selector Memory

Traditional AI testing tools send the entire DOM to an expensive LLM every single time a test runs. **Specter doesn't.**

We built a multi-tier caching system using SQLite (`better-sqlite3`). Specter learns which selectors are stable and relies on local memory before ever making an API call. Bad selectors decay in confidence, while successful ones are prioritized.

```mermaid
graph TD
    A[Playwright Attempts Native Click] --> B{Selector Broken?}
    B -- No --> C[Continue Pipeline]

    B -- Yes --> D[Query SQLite learned_selectors]

    D --> E{Cache Hit &<br>Confidence > 0.3?}

    E -- Yes --> F[Use Cached Fallback Selector]
    F --> G[Execute Action & Update Hit Count]

    E -- No --> H[Capture Fresh DOM & Screenshot]
    H --> I((Call LLM: SelectorExpert))
    I --> J[AI Discovers New Selector]
    J --> K[(Save New Selector to SQLite)]
    K --> G
```

Here's what it looks like in action:

```
Step 3: click → "Add Product" — FAILED
  🧠 Self-Learning: using cached fix "button:has-text('Add Product')"
  ✓ Step 3: FIXED (Cache) → button:has-text('Add Product')
```

- **First failure:** AI finds the fix → saves it to `learned_selectors` cache
- **Every run after:** Instant fix from cache — **zero API cost, zero latency**
- **Stale selectors:** Confidence decays automatically over time. No manual cleanup.

### 🎛️ Bring Your Own Model (BYOM)

Every agent in the pipeline can use a **different LLM provider and model**. Stop burning GPT-4o credits on tasks a local model can handle:

```
┌─────────────────────┬─────────────────────────────────────┐
│ Agent               │ Recommended Model                   │
├─────────────────────┼─────────────────────────────────────┤
│ Code Analyst        │ Gemini 2.0 Flash (fast, free tier)  │
│ Route Navigator     │ Ollama / Gemma 4 (local, free)      │
│ Selector Expert     │ Ollama / Gemma 4 (local, free)      │
│ Scenario Writer     │ GPT-4o or Claude Sonnet (reasoning) │
│ Script Writer       │ Claude Sonnet (code generation)     │
│ Verifier            │ GPT-4o (analysis)                   │
└─────────────────────┴─────────────────────────────────────┘
```

**Supported providers:** Google Gemini • OpenAI • Anthropic Claude • OpenRouter • Ollama (fully local)

### ⚡ 4-Tier Action Fallbacks

Every browser interaction goes through a hardened fallback chain at **native Playwright speed**. The AI is only involved when everything else fails:

```
Tier 1 → Playwright native click/fill (fastest)
Tier 2 → Force click, bypassing overlays and animations
Tier 3 → Role-based and label-based lookups (getByRole, getByLabel)
Tier 4 → JavaScript DOM dispatch (last resort)
```

95% of steps execute at full Playwright speed with **zero AI overhead**.

### 📊 5-Tier Persistent Caching (SQLite)

Every expensive operation is cached. Re-runs on unchanged code are **near-instant**:

| Cache Layer | What's Cached | Cache Key |
|---|---|---|
| **LLM Response** | Full AI responses | `provider + model + prompt hash` |
| **AST Parse** | Component/field/button extraction | `file content hash` |
| **AppMap** | Full source analysis | `files hash` |
| **Scenarios** | Generated test scenarios | `DOM hash + prompt hash` |
| **Selectors** | Resolved selector dictionaries | `DOM hash + appmap hash` |

---

## 🏗️ How It Works

<p align="center">
  <img src="docs/architecture.png" alt="Specter Architecture" width="90%" />
</p>

Specter runs a **fixed Directed Acyclic Graph (DAG)** of specialized agents — no unpredictable "agent decides what to do next" loops:

```
codeAnalyst → ┬─→ routeNavigator → selectorExpert ─┐
              └─→ scenarioWriter ───────────────────┘
                                    ↓
                              scriptWriter
                                    ↓
                            browserExecutor
                                    ↓
                               verifier
```

| # | Agent | What it does |
|---|---|---|
| 1 | **Code Analyst** | Parses your source code with AST + AI to extract every component, field, button, route, and selector |
| 2 | **Route Navigator** | Scores routes against your prompt, navigates the browser to the right page, captures a fresh DOM snapshot |
| 3 | **Selector Expert** | Maps UI element labels to the best Playwright selectors using the live DOM |
| 4 | **Scenario Writer** | Generates step-by-step test scenarios from your prompt + the app map |
| 5 | **Script Writer** | Compiles scenarios into executable Playwright step sequences |
| 6 | **Browser Executor** | Runs each step against the real browser with self-healing and re-snapshotting |
| 7 | **Verifier** | Analyzes execution results, console errors, network failures, and produces the final report |

---

## 🚀 Quick Start

### Prerequisites

- **Node.js** 18+
- **npm** 9+
- An API key for at least one LLM provider (Gemini free tier works great)

### 1. Clone & Install

```bash
git clone https://github.com/khaledbourghida/specter.git
cd specter
npm install
npx playwright install chromium
```

### 2. Configure

Create a `.env` file in the root:

```env
# Required — at least one API key
API_PROVIDER=gemini
API_KEY=your_gemini_api_key

# Optional — local models
OLLAMA_HOST=http://localhost:11434

# Optional — fine-tune timeouts (ms)
TIMEOUT_NAV=15000
TIMEOUT_ACTION=5000
TIMEOUT_FALLBACK=3000
```

### 3. Run

```bash
# Electron desktop app
npm start

# Or headless server mode
npm run server
```

Open `http://localhost:3001`, paste your target URL, select your source files, type your prompt, and let Specter do its thing.

---

## ⚙️ Configuration

### Per-Agent Model Routing

Edit `settings.json` or use the built-in Settings UI to assign different models to different agents:

```json
{
  "api": {
    "provider": "gemini",
    "model": "gemini-2.0-flash",
    "apiKey": "..."
  },
  "agents": {
    "codeAnalyst": {
      "provider": "gemini",
      "model": "gemini-2.0-flash"
    },
    "scenarioWriter": {
      "provider": "openai",
      "model": "gpt-4o",
      "apiKey": "sk-..."
    },
    "selectorExpert": {
      "provider": "ollama",
      "model": "gemma3:4b"
    }
  },
  "timeouts": {
    "navigation": 15000,
    "action": 5000,
    "fallback": 3000,
    "networkIdle": 5000
  }
}
```

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `API_PROVIDER` | `gemini` | Default LLM provider |
| `API_KEY` | — | Default API key |
| `OLLAMA_HOST` | `http://localhost:11434` | Ollama server URL |
| `AGENT_CACHE_DIR` | `.ai-agent-cache` | SQLite cache location |
| `TIMEOUT_NAV` | `15000` | Navigation timeout (ms) |
| `TIMEOUT_ACTION` | `5000` | Primary action timeout (ms) |
| `TIMEOUT_FALLBACK` | `3000` | Fallback action timeout (ms) |
| `TIMEOUT_NETWORK_IDLE` | `5000` | Network idle wait (ms) |

---

## 📁 Project Structure

```
specter/
├── agents/                  # The 7 specialized AI agents
│   ├── coordinator.js       # DAG orchestrator
│   ├── codeAnalyst.js       # Source code → AppMap (AST + AI)
│   ├── routeNavigator.js    # Prompt → route → navigate
│   ├── selectorExpert.js    # DOM → selector dictionary
│   ├── scenarioWriter.js    # Prompt → test scenarios
│   ├── scriptWriter.js      # Scenarios → Playwright steps
│   ├── browserExecutor.js   # Steps → live browser execution
│   ├── stepFixer.js         # Self-healing selector repair
│   └── verifier.js          # Results → final report
├── api/                     # LLM provider adapters
│   ├── gemini.js
│   ├── openai.js
│   ├── anthropic.js
│   ├── openrouter.js
│   └── ollama.js
├── server/                  # Core infrastructure
│   ├── actions.js           # 4-tier Playwright action fallbacks
│   ├── browser.js           # Session & page management
│   ├── cache.js             # SQLite persistent cache
│   ├── llmClient.js         # Unified LLM client with caching
│   └── settings.js          # Config management
├── client/                  # Web UI
├── main.js                  # Electron entry point
└── settings.json            # Per-agent model configuration
```

---

## 🤝 Contributing

We're actively building and would love contributions! Here are some high-impact areas:

- 🏗️ **Pipeline Configuration** — Make the agent DAG configurable via JSON instead of hardcoded
- ♿ **Accessibility Agent** — Add a new agent node that checks WCAG compliance during test runs
- 📊 **Dashboard** — Build a React frontend to visualize cached selectors, test history, and agent performance
- 🧪 **More Frameworks** — Extend the Code Analyst to support Vue, Svelte, and Angular patterns
- 📝 **Test Export** — Export generated tests as standalone `.spec.ts` files for CI integration

Check out the [Issues](../../issues) page or open a PR!

---

## 📄 License

[MIT](LICENSE) — Use it, fork it, ship it.

---

<p align="center">
  <sub>Built with Playwright, Electron, and a ghost that never sleeps 👻</sub>
</p>
