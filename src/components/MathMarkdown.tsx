import ReactMarkdown, { type Options } from 'react-markdown';
import type { PluggableList } from 'unified';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';

const mathRemarkPlugin: PluggableList[number] = [remarkMath, { singleDollarTextMath: false }];
const plugins: PluggableList = [[rehypeKatex, { trust: false, strict: 'ignore', throwOnError: false, maxSize: 20, maxExpand: 1000 }]];

export default function MathMarkdown({ remarkPlugins, ...props }: Options) {
  const combined: PluggableList = remarkPlugins ? [...remarkPlugins, mathRemarkPlugin] : [mathRemarkPlugin];
  return <ReactMarkdown {...props} remarkPlugins={combined} rehypePlugins={plugins} />;
}
