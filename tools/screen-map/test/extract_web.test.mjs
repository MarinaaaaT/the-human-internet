// node --test tools/screen-map/test/*.test.mjs
//
// Fixture tests build a tiny Next app in a temp folder and check the
// extractor's rules. The pinned test checks the real site's links, so a
// change to the extractor that drops or invents one shows up here. A site
// change that adds a link only needs the new line added to PINNED_LINKS.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extract, ExtractionError } from '../extract_web.mjs';

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..');

function fixture(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'screen-map-web-'));
  fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(dir, 'node_modules'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"private":true}');
  fs.writeFileSync(path.join(dir, 'tsconfig.json'), JSON.stringify({
    compilerOptions: { jsx: 'preserve', strict: true, module: 'esnext', moduleResolution: 'bundler', baseUrl: '.', paths: { '@/*': ['./src/*'] } },
    include: ['src/**/*'],
  }));
  for (const [name, body] of Object.entries(files)) {
    const full = path.join(dir, name);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  }
  return dir;
}
const edges = (out) => out.links.map((l) => `${l.from} -> ${l.to} (${l.kind}${l.global ? ', global' : ''})`).sort();

test('routes, constants, components and the header', () => {
  const dir = fixture({
    'src/content/site.ts': `export const ROUTES = { home: '/', about: '/about' } as const;\nexport const STORE = 'https://apps.apple.com/app/x';\nexport const NAV = [{ label: 'About', href: ROUTES.about }] as const;`,
    'src/components/Header.tsx': `import Link from 'next/link';\nimport { NAV, ROUTES } from '@/content/site';\nexport function Header() { return <nav><Link href={ROUTES.home}>Home</Link>{NAV.map((n) => <Link key={n.href} href={n.href}>{n.label}</Link>)}</nav>; }`,
    'src/components/Cta.tsx': `import { STORE } from '@/content/site';\nexport function Cta({ to }: { to: string }) { return <a href={to}>Go</a>; }\nexport function Store() { return <Cta to={STORE} />; }`,
    'src/app/layout.tsx': `import { Header } from '@/components/Header';\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body><Header />{children}</body></html>; }`,
    'src/app/page.tsx': `import { Store } from '@/components/Cta';\nexport default function Home() { return <main><Store /></main>; }`,
    'src/app/about/page.tsx': `import Link from 'next/link';\nexport default function About() { return <Link href={\`/\${'abc'}\`}>A photo</Link>; }`,
    'src/app/[code]/page.tsx': `export default function P() { return <a href="#top">Top</a>; }`,
    'src/app/unused/page.tsx': `export default function U() { return null; }`,
  });
  const out = extract(dir, { global: ['Header', 'NAV'] });
  assert.deepEqual(out.screens.filter((s) => s.kind === 'page').map((s) => s.route).sort(), ['/', '/[code]', '/about', '/unused']);
  assert.deepEqual(edges(out).filter((e) => !e.includes('global')), [
    'about -> code (link)',
    'home -> ext-apps-apple-com (external)',
  ]);
  // The header's links are on every page, marked global.
  assert.ok(edges(out).includes('unused -> about (link, global)'));
  assert.ok(edges(out).includes('about -> home (link, global)'));
});

test('an href it cannot resolve stops it, with the file and line', () => {
  const dir = fixture({
    'src/app/page.tsx': `export default function Home() { const u = Math.random() > 0.5 ? 'a' : process.env.X!; return <a href={u.trim()}>x</a>; }`,
  });
  assert.throws(() => extract(dir), (e) => e instanceof ExtractionError && /src\/app\/page\.tsx:1: can't resolve u\.trim\(\)/.test(e.message));
  // …unless the notes say where it goes.
  const out = extract(dir, { hrefs: { 'u.trim()': 'external:Somewhere' } });
  assert.deepEqual(edges(out), ['home -> ext-somewhere (external)']);
});

test('a path that is no route stops it', () => {
  const dir = fixture({ 'src/app/page.tsx': `export default function Home() { return <a href="/nowhere">x</a>; }` });
  assert.throws(() => extract(dir), /links to \/nowhere, which matches no route/);
});

test('fetch, router.push and route handlers', () => {
  const dir = fixture({
    'src/app/page.tsx': `'use client';\nimport { useRouter } from 'next/navigation';\nexport default function Home() { const router = useRouter(); return <button onClick={async () => { await fetch(\`/\${'x'}/report\`, { method: 'POST' }); router.push('/done'); }}>Go</button>; }`,
    'src/app/done/page.tsx': `export default function Done() { return null; }`,
    'src/app/[id]/report/route.ts': `export async function POST() { return new Response(null); }`,
    'src/app/fonts/route.ts': `export async function GET() { return new Response(null); }`,
  });
  const out = extract(dir);
  assert.deepEqual(edges(out), ['home -> done (link)', 'home -> id-report (request)']);
  // An endpoint nothing links to is left off the map.
  assert.ok(!out.screens.some((s) => s.id === 'fonts'));
});

test('dialogs are listed on the pages that render them', () => {
  const dir = fixture({
    'src/components/Report.tsx': `export function Report() { return <Dialog><DialogTitle>Report this photo</DialogTitle></Dialog>; }\nfunction Dialog(p: { children: React.ReactNode }) { return <div>{p.children}</div>; }\nfunction DialogTitle(p: { children: React.ReactNode }) { return <h2>{p.children}</h2>; }`,
    'src/app/page.tsx': `import { Report } from '@/components/Report';\nexport default function Home() { return <Report />; }`,
  });
  const home = extract(dir).screens.find((s) => s.id === 'home');
  assert.deepEqual(home.dialogs.map((d) => d.title), ['Report this photo']);
});

// ---- the real site ------------------------------------------------------
const PINNED_LINKS = [
  'about -> about-verification (link)',
  'about -> ext-apps-apple-com (external)',
  'about -> ext-discord-gg (external)',
  'about -> ext-thehumaninternet-featurebase-app (external)',
  'about -> home (link)',
  'about-privacy-policy -> about (link)',
  'about-privacy-policy -> ext-discord-gg (external)',
  'about-privacy-policy -> ext-email (external)',
  'about-privacy-policy -> ext-stripe-com (external)',
  'about-privacy-policy -> ext-the-human-internet-com (external)',
  'about-privacy-policy -> home (link)',
  'about-verification -> about (link)',
  'about-verification -> about-privacy-policy (link)',
  'about-verification -> ext-contentauthenticity-org (external)',
  'about-verification -> ext-developer-apple-com (external)',
  'about-verification -> ext-support-apple-com (external)',
  'about-verification -> home (link)',
  'home -> about (link)',
  'home -> about-verification (link)',
  'home -> ext-apps-apple-com (external)',
  'home -> photoId (link)',
  'photoId -> about-verification (link)',
  'photoId -> ext-apps-apple-com (external)',
  'photoId -> ext-social-profiles (external)',
  'photoId -> ios-app (deeplink)',
  'photoId -> photoId-download (link)',
  'photoId -> photoId-report (request)',
];

test('the site, pinned', { skip: process.env.SCREEN_MAP_SKIP_PIN ? 'SCREEN_MAP_SKIP_PIN is set' : false }, async () => {
  const yaml = (await import('yaml')).default;
  const notes = yaml.parse(fs.readFileSync(path.join(REPO, 'tools/screen-map/screen-map.notes.yml'), 'utf8'));
  const out = extract(REPO, { hrefs: notes.hrefs, global: notes.global });
  const got = [...new Set(out.links.filter((l) => !l.global).map((l) => `${l.from} -> ${l.to} (${l.kind})`))].sort();
  assert.deepEqual(got, PINNED_LINKS);
});
