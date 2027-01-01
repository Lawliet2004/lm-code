import { useState } from 'react';
import { ArrowUp, Folder } from 'lucide-react';
import type { ResolvedTheme } from '../../lib/appearance';
import { ThinkingIndicator } from '../ActivityIndicator';
import { ChatMark } from '../ChatMark';
import { CodeBlock } from '../CodeBlock';
import { OptionSelect } from '../ui/OptionSelect';

const samples = {
  typescript: `// Welcome a new teammate
function greet(name: string) {
  return "Hello, " + name;
}
greet("Sam").repeat(2);`,
  python: `# Welcome a new teammate
def greet(name: str) -> str:
    return f"Hello, {name}"

print(greet("Sam") * 2)`,
  rust: `// Welcome a new teammate
fn greet(name: &str) -> String {
    format!("Hello, {name}")
}`,
  json: `{
  "name": "Sam",
  "visits": 2,
  "active": true
}`,
  xml: `<!-- Welcome message -->
<section class="welcome">
  <a href="/">Hello, Sam</a>
</section>`,
} as const;

/** The app in small, drawn with the real colors, fonts and motion. */
export function AppearancePreview({ theme, codeFirst, run }: { theme: ResolvedTheme; codeFirst: boolean; run: string }) {
  const [language, setLanguage] = useState<keyof typeof samples>('typescript');
  return <div className="appearance-preview" role="region" aria-label="Live theme preview" data-theme-shown={theme}>
    <div className="appearance-mini-sidebar" aria-hidden="true">
      <span className="appearance-mini-brand"><ChatMark />LM Code</span>
      <span className="appearance-mini-project"><Folder size={13} />Studio</span>
      <span data-selected>Welcome message</span>
      <span>Launch film</span>
      <span>Fix the login page</span>
    </div>
    <div className="appearance-mini-chat">
      <p className="appearance-mini-user">Add a welcome message.</p>
      <div key={run} className="appearance-mini-step"><ThinkingIndicator />Thinking</div>
      <p className="appearance-mini-answer">New teammates now see a greeting.</p>
      <div className="appearance-mini-input" aria-hidden="true">Ask a follow-up<span><ArrowUp size={15} /></span></div>
    </div>
    <div className="appearance-mini-code">
      {codeFirst && <label>Sample
        <OptionSelect label="Sample" value={language} onChange={next => setLanguage(next as keyof typeof samples)}>
          <option value="typescript">TypeScript</option><option value="python">Python</option><option value="rust">Rust</option><option value="json">JSON</option><option value="xml">HTML</option>
        </OptionSelect></label>}
      <CodeBlock code={samples[language]} language={language} ariaLabel="Syntax color preview" lineNumbers />
    </div>
  </div>;
}
