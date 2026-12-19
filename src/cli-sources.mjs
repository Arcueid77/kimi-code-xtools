// Shared by the renderer, feature search and the local handoff service.
export const cliSources = Object.freeze({
  claude: 'Claude Code',
  codex: 'Codex CLI',
  gemini: 'Gemini CLI',
  opencode: 'OpenCode',
  kimi: 'Kimi CLI',
  mcode: 'MiniMax Code',
  zcode: 'ZCode',
  workbuddy: 'WorkBuddy',
  codebuddy: 'CodeBuddy CLI',
  copilot: 'GitHub Copilot CLI',
  openclaw: 'OpenClaw',
  agy: 'Antigravity',
  grokbuild: 'Grok Build',
  dsh: 'DeepSeek Harness',
  qoder: 'Qoder CLI',
  omp: 'Oh My Pi',
  cowork: 'Claude Desktop (Cowork)',
  qwen: 'Qwen Code',
  pi: 'Pi',
  droid: 'Factory Droid',
  cline: 'Cline',
  vibe: 'Mistral Vibe',
  hermes: 'Hermes Agent',
  goose: 'Goose',
});

export const cliSourceCount = Object.keys(cliSources).length;
