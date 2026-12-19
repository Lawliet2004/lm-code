import { useEffect, useMemo, useState } from 'react';
import { api, errorMessage, nativeAvailable } from '../lib/api';

// In opaque-origin sandboxed iframes (`sandbox="allow-scripts"` without
// `allow-same-origin`), accessing window.localStorage or sessionStorage throws
// SecurityError. Provide a per-preview in-memory fallback so self-contained
// HTML apps/games (e.g. high-score counters) work without touching app storage.
const STORAGE_SHIM_SCRIPT = `<script>(function(){function makeStore(){var data=new Map();var api={get length(){return data.size;},clear:function(){data.clear();},getItem:function(k){var key=String(k);return data.has(key)?data.get(key):null;},key:function(i){var keys=Array.from(data.keys());var idx=Number(i);return idx>=0&&idx<keys.length?keys[idx]:null;},removeItem:function(k){data.delete(String(k));},setItem:function(k,v){data.set(String(k),String(v));}};return new Proxy(api,{get:function(target,prop){if(prop in target)return Reflect.get(target,prop);if(typeof prop==='string'&&data.has(prop))return data.get(prop);return undefined;},set:function(target,prop,value){if(typeof prop!=='string')return false;data.set(prop,String(value));return true;},has:function(target,prop){return prop in target||(typeof prop==='string'&&data.has(prop));},deleteProperty:function(target,prop){if(typeof prop!=='string')return false;return data.delete(prop);},ownKeys:function(){return Array.from(data.keys());},getOwnPropertyDescriptor:function(target,prop){if(typeof prop==='string'&&data.has(prop))return{value:data.get(prop),enumerable:true,configurable:true,writable:true};return undefined;}});}['localStorage','sessionStorage'].forEach(function(name){var usable=false;try{usable=Boolean(window[name]);}catch(_){usable=false;}if(!usable){try{Object.defineProperty(window,name,{value:makeStore(),configurable:true});}catch(_){}}});})();</script>`;

function injectIntoDocument(code: string, headPrefix: string): string {
  const headMatch = /<head(?:\s[^>]*)?>/i.exec(code);
  if (headMatch && !/<(?:body|script)\b/i.test(code.slice(0, headMatch.index))) {
    const insertAt = headMatch.index + headMatch[0].length;
    return code.slice(0, insertAt) + headPrefix + code.slice(insertAt);
  }
  const htmlMatch = /<html(?:\s[^>]*)?>/i.exec(code);
  if (htmlMatch && !/<script\b/i.test(code.slice(0, htmlMatch.index))) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return code.slice(0, insertAt) + `<head>${headPrefix}</head>` + code.slice(insertAt);
  }
  const doctypeMatch = /^\s*<!doctype[^>]*>/i.exec(code);
  if (doctypeMatch) {
    const insertAt = doctypeMatch[0].length;
    return code.slice(0, insertAt) + headPrefix + code.slice(insertAt);
  }
  return headPrefix + code;
}

export function buildHtmlPreviewDoc(code: string, options?: { storageShim?: boolean }): string {
  const dark = document.documentElement.dataset.theme === 'dark'
    || (document.documentElement.dataset.theme !== 'light'
      && Boolean(window.matchMedia?.('(prefers-color-scheme: dark)').matches));
  // Keep baseline styles before page styles so complete HTML documents win.
  const base = `<style>html{color-scheme:${dark ? 'dark' : 'light'}}body{font-family:'IBM Plex Sans',system-ui,sans-serif;margin:0;padding:16px;line-height:1.55;font-size:14px;background:${dark ? '#1f2521' : '#ffffff'};color:${dark ? '#e5eae4' : '#26382f'}}</style>`;
  const headPrefix = options?.storageShim ? `${base}${STORAGE_SHIM_SCRIPT}` : base;
  return injectIntoDocument(code, headPrefix);
}

type PreviewState =
  | { status: 'loading' }
  | { status: 'ready'; id: string; url: string }
  | { status: 'error'; message: string };

export function HtmlPreviewFrame({
  code,
  title,
  className = 'canvas-frame',
  allowScripts = true,
  showNote = true,
}: {
  code: string;
  title: string;
  className?: string;
  allowScripts?: boolean;
  showNote?: boolean;
}) {
  const htmlDoc = useMemo(
    () => buildHtmlPreviewDoc(code, { storageShim: allowScripts }),
    [code, allowScripts],
  );
  const useNativeProtocol = allowScripts && nativeAvailable;
  const [state, setState] = useState<PreviewState>({ status: 'loading' });

  useEffect(() => {
    if (!useNativeProtocol) return;
    let cancelled = false;
    let activeId: string | null = null;
    setState({ status: 'loading' });
    void api.registerHtmlPreview(htmlDoc)
      .then(handle => {
        if (cancelled) {
          void api.releaseHtmlPreview(handle.id).catch(() => {});
          return;
        }
        activeId = handle.id;
        setState({ status: 'ready', id: handle.id, url: handle.url });
      })
      .catch(err => {
        if (!cancelled) {
          setState({ status: 'error', message: errorMessage(err) });
        }
      });
    return () => {
      cancelled = true;
      if (activeId) {
        const id = activeId;
        activeId = null;
        void api.releaseHtmlPreview(id).catch(() => {});
      }
    };
  }, [useNativeProtocol, htmlDoc]);

  const noteText = allowScripts
    ? 'Sandboxed preview · Scripts run isolated with no app or network access.'
    : 'Scripts are disabled in SVG preview.';

  if (!allowScripts) {
    return (
      <>
        <iframe
          className={className}
          sandbox=""
          referrerPolicy="no-referrer"
          title={title}
          srcDoc={htmlDoc}
        />
        {showNote && <p className="canvas-note">{noteText}</p>}
      </>
    );
  }

  if (!useNativeProtocol) {
    return (
      <>
        <iframe
          className={className}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          title={title}
          srcDoc={htmlDoc}
        />
        {showNote && <p className="canvas-note">{noteText}</p>}
      </>
    );
  }

  return (
    <>
      {state.status === 'ready' && (
        <iframe
          className={className}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          title={title}
          src={state.url}
        />
      )}
      {state.status === 'loading' && (
        <div className={className} role="status" aria-label={`Loading preview for ${title}`} />
      )}
      {state.status === 'error' && (
        <p className="canvas-note" role="alert">Could not open preview: {state.message}</p>
      )}
      {showNote && state.status !== 'error' && <p className="canvas-note">{noteText}</p>}
    </>
  );
}
