/** Styles of all the pages. The pages have no scripts and load nothing from other hosts. */
export const STYLES = `
:root {
  color-scheme: light dark;
  --bg: #f5f6f8; --panel: #ffffff; --text: #1b1f24; --muted: #68727f; --line: #e2e5ea;
  --accent: #1d5fd1; --code-bg: #fafbfc;
  --add-bg: #e3f6e8; --add-text: #0f5f2a; --del-bg: #fde8e8; --del-text: #a01818;
  --chg-bg: #fff4d6; --chg-text: #7a5200;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0e1014; --panel: #161a20; --text: #e4e7eb; --muted: #8a94a3; --line: #272c35;
    --accent: #74a9ff; --code-bg: #11141a;
    --add-bg: #11301c; --add-text: #7fe0a0; --del-bg: #3b1719; --del-text: #ff9c9c;
    --chg-bg: #33290e; --chg-text: #efc35d;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--text);
  font: 15px/1.5 system-ui, -apple-system, 'Segoe UI', sans-serif;
}
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code, pre, .diff { font: 13px/1.5 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.top { padding: 12px 16px; border-bottom: 1px solid var(--line); background: var(--panel); }
.top a { color: var(--text); font-weight: 600; }
main { max-width: 1240px; margin: 0 auto; padding: 16px; }
h1 { margin: 8px 0 12px; font-size: 20px; overflow-wrap: anywhere; }
h2 { margin: 0 0 10px; font-size: 16px; }
h3 { margin: 16px 0 6px; font-size: 14px; }
section, .panel {
  margin: 0 0 16px; padding: 14px 16px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--panel);
}
.note { margin: 6px 0; color: var(--muted); }
.error { margin: 6px 0; color: var(--del-text); }
.muted { color: var(--muted); }
.nav { display: flex; flex-wrap: wrap; gap: 4px 16px; margin: 0 0 16px; }
.facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; }
.facts dt { color: var(--muted); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.scroll { overflow-x: auto; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 6px 10px 6px 0; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
th { color: var(--muted); font-weight: 500; white-space: nowrap; }
td code { font-size: 12px; white-space: nowrap; }
tr.changed td:last-child { background: var(--chg-bg); color: var(--chg-text); }
.reading { display: block; color: var(--muted); font-size: 13px; }
tr.changed .reading { color: inherit; }
pre {
  margin: 8px 0 0; padding: 10px 12px; max-height: 75vh; overflow: auto; border: 1px solid var(--line);
  border-radius: 6px; background: var(--code-bg);
}
pre.wrap { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 40vh; }
pre.numbered { counter-reset: line; }
pre.numbered .l::before {
  counter-increment: line; content: counter(line); display: inline-block; width: 5ch;
  margin-right: 2ch; color: var(--muted); text-align: right; user-select: none;
}
details { margin: 8px 0 0; }
summary { cursor: pointer; }
.diff {
  margin: 8px 0 0; max-height: 80vh; overflow: auto; border: 1px solid var(--line); border-radius: 6px;
  background: var(--code-bg);
}
.diff .rows { min-width: max-content; }
.r { display: flex; white-space: pre; }
.r .g { flex: 0 0 6ch; padding-right: 1ch; color: var(--muted); text-align: right; user-select: none; }
.r .s { flex: 0 0 3ch; text-align: center; user-select: none; }
.r .t { flex: 1 0 auto; padding-right: 12px; }
.r.add { background: var(--add-bg); color: var(--add-text); }
.r.del { background: var(--del-bg); color: var(--del-text); }
.r.chg { background: var(--chg-bg); color: var(--chg-text); }
.r.skip { padding: 2px 12px; border-block: 1px solid var(--line); color: var(--muted); }
.stats .add, .stats .del, .stats .chg { padding: 1px 6px; border-radius: 4px; }
.stats .add { background: var(--add-bg); color: var(--add-text); }
.stats .del { background: var(--del-bg); color: var(--del-text); }
.stats .chg { background: var(--chg-bg); color: var(--chg-text); }
.pair { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; }
.pair .panel { margin: 0; }
.pager { display: flex; gap: 16px; margin-top: 12px; }
.button {
  display: inline-block; padding: 6px 14px; border: 1px solid var(--accent); border-radius: 6px;
  color: var(--accent); font-weight: 600;
}
.button:hover { background: var(--accent); color: var(--panel); text-decoration: none; }
`;
