# 🤖 Agentic-UI-Test (Name Placeholder)
**A Multi-Agent, Self-Healing UI Testing Framework powered by Local & Cloud LLMs.**

[![GitHub stars](https://img.shields.io/github/stars/yourusername/yourrepo?style=social)](https://github.com/yourusername/yourrepo/stargazers)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![PRs Welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](http://makeapullrequest.com)

Agentic-UI-Test is a next-generation browser automation tool. Instead of writing brittle Playwright scripts, you declare your testing intent in natural language. A Directed Acyclic Graph (DAG) of specialized AI agents will explore the DOM, write the test, execute it, and self-heal broken selectors on the fly.

> **Demo Video Here** > *(Insert your fast-paced, edited 30-second .gif or .mp4 here showing the split-screen UI)*

## 🛑 The Problem with Traditional UI Testing
1. **Playwright/Cypress tests are brittle:** A simple UI change breaks hardcoded selectors.
2. **Single-Prompt AI is too slow:** Passing the whole DOM to GPT-4 for every single click takes forever and costs a fortune.

## ✨ The Solution: Killer Features

### 1. 🧠 Self-Healing Selector Memory (SQLite)
Unlike stateless AI wrappers, this framework *learns*. It caches successful DOM locators in a local SQLite database (`.ai-agent-cache/cache.db`). 
* If a selector fails, it checks the DB for past successful variants.
* Bad selectors automatically decay in confidence over time.
* The LLM is only called as an absolute last resort.

### 2. 🎛️ Bring Your Own Model (BYOM) Routing
Stop wasting GPT-4o credits on basic DOM parsing. Our multi-agent architecture allows you to map different LLMs to different tasks in `settings.json`:
* `RouteNavigator`: 🦙 Ollama (Llama 3 / Gemma 4 - Free & Fast)
* `SelectorExpert`: 🦙 Ollama (Gemma 4 - Free)
* `ScriptWriter`: 🧠 Anthropic Claude 3.5 Sonnet (High reasoning)
* `Verifier`: 🤖 OpenAI GPT-4o (High reasoning)

### 3. ⚡ 3-Tier Action Fallbacks
Executes tests at native Playwright speeds. Every click goes through three phases:
1. Native Playwright execution (Fastest)
2. Robust forced click fallbacks
3. Multi-agent DOM re-evaluation (Only on failure)

---

## 🏗️ How it Works (The DAG Architecture)

*(Insert your `image_dcfceb.png` diagram here)*

Our system doesn't rely on a single confused AI. It operates as a pipeline of specialized agents:

| Agent | Role |
| :--- | :--- |
| **Code Analyst** | Parses your natural language intent into target actions. |
| **Route Navigator** | Explores the DOM natively and captures state. |
| **Selector Expert** | Finds the most stable CSS/XPath locators. |
| **Scenario Writer** | Drafts the step-by-step logic. |
| **Script Writer** | Compiles the logic into executable Playwright code. |
| **Verifier** | Analyzes the final run and outputs the pass/fail report. |

---

## 🚀 Quick Start

### 1. Install
```bash
git clone [https://github.com/yourusername/yourrepo.git](https://github.com/yourusername/yourrepo.git)
cd yourrepo
npm install
2. Configure Settings
Create a .env file in the root directory:

Extrait de code
# Global Default API
API_PROVIDER=gemini
API_KEY=your_api_key_here

# Cache and Timeouts
AGENT_CACHE_DIR=.ai-agent-cache
TIMEOUT_NAV=15000
TIMEOUT_ACTION=3000
(To configure per-agent models, edit the generated settings.json file or use the web UI).

3. Run the Server
Bash
npm start
The Express + WebSocket server will start on http://localhost:3001. Open the web client, type your prompt, and watch the agents go to work.

🤝 Contributing
We need your help to make this the ultimate open-source testing tool!
Check out our Issues page. We are currently looking for help with:

Abstracting the coordinator.js DAG into a purely JSON-configurable pipeline.

Adding an AccessibilityChecker agent node.

Building out the React frontend dashboard to visualize the SQLite learned_selectors.

License
MIT


***

### Why this README will get you stars:
1. **It leads with value:** "Self-Healing Memory" and "BYOM" immediately tell developers that this isn't just another ChatGPT wrapper; it is a serious tool built for performance and cost-saving.
2. **It uses visuals properly:** Putting your DAG table and diagram right in the middle breaks up the text and proves the architecture is robust.
3. **It's deeply honest:** Acknowledging the problem (single-prompt AI is slow/expensive) builds immense trust with developers.

### Next Steps
Now that the code is fixed and the README is written, your next focus should be:
1. Polish that 30-second demo GIF we talked about earlier.
2. Put the repo public.
3. Post it to **HackerNews (Show HN)**, **Reddit (r/webdev, r/javascript, r/machinelearning)**, and **Twitter/X**.

Do you need help drafting the launch post for HackerNews or Reddit to maximize your initial traffic?