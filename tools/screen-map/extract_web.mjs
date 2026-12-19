// Reads the website's source and lists its pages and the links between them.
//
//   node tools/screen-map/extract_web.mjs [--notes screen-map.notes.json]  → JSON on stdout
//
// A *screen* is a `page.tsx` under `src/app` (its URL route). Route handlers
// (`route.ts`) are listed as endpoints, and every external destination
// (App Store, Discord, the iOS app's custom scheme…) as one node per place.
//
// A *link* is an `href` (or any `…Href` prop), a `fetch()`, `router.push()`
// or `redirect()` whose target this extractor can work out, attributed to
// every page that ends up rendering it. It uses the TypeScript compiler, so
// `ROUTES.about`, `SECTION_LINKS.humanity` and `EXAMPLE_VERIFICATION_PATH`
// resolve from their real types and declarations, not by pattern-matching.
//
// A value that is only passed through (`href={link.href}`, a prop) is
// skipped there and picked up where it's written. Anything else it can't
// resolve, or that resolves to a path that is no route, stops it with the
// file and line: add the value to `hrefs` in screen-map.notes.yml, or teach
// this file the pattern. It never drops a link silently.

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const KIND_BY_CALL = { fetch: 'request', push: 'link', replace: 'link', redirect: 'redirect' };
const ASSET = /\.(svg|png|jpe?g|gif|webp|ico|css|js|txt|xml|json|woff2?|otf|ttf|mp4|webm)$/i;

export class ExtractionError extends Error {}

export function routeId(route) {
  if (route === '/') return 'home';
  return route.slice(1).replace(/\[\.{0,3}(\w+)\]/g, '$1').replace(/[^A-Za-z0-9]+/g, '-');
}

function routeFromDir(appDir, dir) {
  const rel = path.relative(appDir, dir);
  const segs = rel ? rel.split(path.sep) : [];
  if (segs.some((s) => s.startsWith('_') || s.startsWith('@'))) return null;
  return '/' + segs.filter((s) => !/^\(.*\)$/.test(s)).join('/');
}

function routeMatcher(route) {
  const parts = route.split('/').filter(Boolean).map((seg) => {
    if (/^\[\[\.\.\..+\]\]$/.test(seg)) return '(?:/.*)?';
    if (/^\[\.\.\..+\]$/.test(seg)) return '/.+';
    if (/^\[.+\]$/.test(seg)) return '/[^/]+';
    return '/' + seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  });
  return new RegExp('^' + (parts.join('') || '/') + '$');
}

function externalNode(value) {
  if (value.startsWith('external:')) {
    const name = value.slice('external:'.length);
    return { id: 'ext-' + name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, kind: 'external' };
  }
  if (/^thehumaninternet:\/\//.test(value)) return { id: 'ios-app', name: 'the human internet app', kind: 'app' };
  if (/^mailto:/.test(value)) return { id: 'ext-email', name: 'Email', kind: 'external' };
  const m = /^https?:\/\/([^/?#]+)/.exec(value);
  if (m) {
    const host = m[1].replace(/^www\./, '');
    return { id: 'ext-' + host.replace(/[^A-Za-z0-9]+/g, '-'), name: host, kind: 'external' };
  }
  return null;
}

export function extract(repoRoot, notes = {}) {
  const require = createRequire(path.join(repoRoot, 'package.json'));
  const ts = require('typescript');
  const appDir = path.join(repoRoot, 'src', 'app');
  const rel = (f) => path.relative(repoRoot, f).split(path.sep).join('/');
  const errors = [];
  const hrefNotes = notes.hrefs || {};
  const globalDecls = new Set(notes.global || []);

  // ---- routes ----------------------------------------------------------
  const pages = [];
  const endpoints = [];
  const layouts = [];
  const notFound = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (/^page\.(t|j)sx?$/.test(ent.name)) pages.push(full);
      else if (/^route\.(t|j)s$/.test(ent.name)) endpoints.push(full);
      else if (/^layout\.(t|j)sx?$/.test(ent.name)) layouts.push(full);
      else if (/^not-found\.(t|j)sx?$/.test(ent.name)) notFound.push(full);
    }
  };
  walk(appDir);
  const screens = [];
  const routes = [];
  for (const file of pages) {
    const route = routeFromDir(appDir, path.dirname(file));
    if (!route) continue;
    const s = { id: routeId(route), route, file: rel(file), line: 1, platform: 'web', kind: 'page', previews: [], dialogs: [] };
    screens.push(s);
    routes.push({ route, screen: s, re: routeMatcher(route), dynamic: route.includes('[') });
  }
  for (const file of endpoints) {
    const route = routeFromDir(appDir, path.dirname(file));
    if (!route) continue;
    const s = { id: routeId(route), route, file: rel(file), line: 1, platform: 'web', kind: 'endpoint', previews: [], dialogs: [] };
    screens.push(s);
    routes.push({ route, screen: s, re: routeMatcher(route), dynamic: route.includes('[') });
  }
  // Static routes win over dynamic ones, pages over endpoints.
  routes.sort((a, b) => (a.dynamic - b.dynamic) || ((a.screen.kind === 'endpoint') - (b.screen.kind === 'endpoint')));
  for (const file of notFound) {
    const route = routeFromDir(appDir, path.dirname(file));
    const s = screens.find((x) => x.route === route && x.kind === 'page');
    if (s) s.not_found = rel(file);
  }
  const home = screens.find((s) => s.route === '/');
  if (!home) throw new ExtractionError('no src/app/page.tsx: there is no home page to start from');

  // ---- the program -----------------------------------------------------
  const configPath = path.join(repoRoot, 'tsconfig.json');
  const cfg = ts.readConfigFile(configPath, ts.sys.readFile);
  const parsed = ts.parseJsonConfigFileContent(cfg.config, ts.sys, repoRoot);
  const srcRoot = path.join(repoRoot, 'src') + path.sep;
  const program = ts.createProgram(parsed.fileNames.filter((f) => f.startsWith(srcRoot)), { ...parsed.options, noEmit: true });
  const checker = program.getTypeChecker();
  const sources = program.getSourceFiles().filter((sf) => sf.fileName.startsWith(srcRoot.split(path.sep).join('/')) || path.resolve(sf.fileName).startsWith(srcRoot));
  const lineOf = (node) => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const where = (node) => `${rel(node.getSourceFile().fileName)}:${lineOf(node)}`;

  // ---- top-level declarations and who references them -----------------
  const topDecl = (node) => {
    let n = node;
    while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent;
    const file = rel(n.getSourceFile().fileName);
    let name = 'module';
    if (ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) name = n.name ? n.name.text : 'default';
    else if (ts.isVariableStatement(n)) {
      const d = n.declarationList.declarations.find((d) => d.pos <= node.pos && node.end <= d.end) || n.declarationList.declarations[0];
      name = ts.isIdentifier(d.name) ? d.name.text : 'module';
    } else if (ts.isExportAssignment(n)) name = 'default';
    return `${file}#${name}`;
  };
  const referrers = new Map(); // declKey -> Set(declKey)
  const addRef = (to, from) => {
    if (to === from) return;
    if (!referrers.has(to)) referrers.set(to, new Set());
    referrers.get(to).add(from);
  };
  for (const sf of sources) {
    const visit = (node) => {
      if (ts.isIdentifier(node) && node.parent && !ts.isImportSpecifier(node.parent) && !ts.isImportClause(node.parent)) {
        let sym = checker.getSymbolAtLocation(node);
        if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
        const decl = sym && sym.declarations && sym.declarations[0];
        if (decl && decl.getSourceFile && path.resolve(decl.getSourceFile().fileName).startsWith(srcRoot)) {
          const declTop = decl.parent && ts.isSourceFile(decl.parent) ? decl : decl;
          const to = topDecl(declTop);
          const from = topDecl(node);
          // A declaration's own name isn't a use of it.
          if (to !== from) addRef(to, from);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }
  // Page and layout default exports are what Next renders. A layout wraps
  // every page under it.
  const defaultKey = (file) => {
    const sf = program.getSourceFile(file);
    for (const st of sf.statements) {
      const mods = ts.canHaveModifiers(st) ? ts.getModifiers(st) || [] : [];
      if (mods.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)) return topDecl(st.name || st);
      if (ts.isExportAssignment(st)) return topDecl(st);
    }
    return `${rel(file)}#default`;
  };
  const pageOfDecl = new Map(); // declKey -> screen id
  for (const file of pages) {
    const s = screens.find((x) => x.file === rel(file));
    if (s) pageOfDecl.set(defaultKey(file), s.id);
  }
  for (const file of endpoints) {
    const s = screens.find((x) => x.file === rel(file));
    if (s) pageOfDecl.set(`${rel(file)}#module`, s.id);
  }
  for (const file of layouts) {
    const lr = routeFromDir(appDir, path.dirname(file));
    const lk = defaultKey(file);
    for (const s of screens) {
      if (s.kind === 'page' && (lr === '/' || s.route === lr || s.route.startsWith(lr + '/'))) {
        // The layout is "referenced" by each page it wraps.
        for (const [k, id] of pageOfDecl) if (id === s.id) addRef(lk, k);
      }
    }
  }
  const memo = new Map();
  const pagesOf = (key, seen = new Set()) => {
    if (memo.has(key)) return memo.get(key);
    if (seen.has(key)) return new Set();
    seen.add(key);
    const out = new Set();
    if (pageOfDecl.has(key)) out.add(pageOfDecl.get(key));
    for (const r of referrers.get(key) || []) for (const p of pagesOf(r, seen)) out.add(p);
    memo.set(key, out);
    return out;
  };
  const isGlobal = (key, seen = new Set()) => {
    if (globalDecls.has(key.split('#')[1])) return true;
    if (seen.has(key) || pageOfDecl.has(key)) return false;
    seen.add(key);
    const refs = [...(referrers.get(key) || [])];
    return refs.length > 0 && refs.every((r) => isGlobal(r, seen));
  };

  // ---- resolving a value ----------------------------------------------
  const isParam = (decl) => {
    let n = decl;
    while (n && (ts.isBindingElement(n) || ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n))) n = n.parent;
    return !!n && ts.isParameter(n);
  };
  const rootIdentifier = (expr) => {
    let e = expr;
    while (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e) || ts.isNonNullExpression(e) || ts.isParenthesizedExpression(e)) e = e.expression;
    return ts.isIdentifier(e) ? e : null;
  };
  const PASS = Symbol('pass-through');
  const resolve = (expr, depth = 0) => {
    if (depth > 12) return null;
    const text = expr.getText();
    if (Object.prototype.hasOwnProperty.call(hrefNotes, text)) return [hrefNotes[text]];
    if (ts.isStringLiteral(expr) || ts.isNoSubstitutionTemplateLiteral(expr)) return [expr.text];
    if (ts.isParenthesizedExpression(expr) || ts.isAsExpression(expr) || ts.isNonNullExpression(expr) || ts.isSatisfiesExpression?.(expr)) return resolve(expr.expression, depth + 1);
    if (expr.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(expr) && expr.text === 'undefined')) return [];
    if (ts.isConditionalExpression(expr)) {
      const a = resolve(expr.whenTrue, depth + 1), b = resolve(expr.whenFalse, depth + 1);
      if (a === PASS || b === PASS) return PASS;
      return a && b ? [...a, ...b] : null;
    }
    if (ts.isBinaryExpression(expr) && [ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.BarBarToken].includes(expr.operatorToken.kind)) {
      const a = resolve(expr.left, depth + 1), b = resolve(expr.right, depth + 1);
      const parts = [a, b].filter((x) => Array.isArray(x));
      return parts.length ? parts.flat() : null;
    }
    if (ts.isTemplateExpression(expr)) {
      let outs = [expr.head.text];
      for (const span of expr.templateSpans) {
        const inner = resolve(span.expression, depth + 1);
        const pieces = Array.isArray(inner) && inner.length ? inner : ['{*}'];
        outs = outs.flatMap((o) => pieces.map((p) => o + p + span.literal.text));
      }
      return outs;
    }
    // The checker knows literal types: ROUTES.about is '/about'.
    const type = checker.getTypeAtLocation(expr);
    const lits = (type.isUnion() ? type.types : [type]).filter((t) => !(t.flags & (ts.TypeFlags.Null | ts.TypeFlags.Undefined)));
    if (lits.length && lits.every((t) => t.isStringLiteral())) return lits.map((t) => t.value);
    // Passed through a prop or a callback parameter: resolved where it's written.
    const root = rootIdentifier(expr);
    if (root) {
      const sym = checker.getSymbolAtLocation(root);
      const decl = sym && sym.declarations && sym.declarations[0];
      if (decl && isParam(decl)) return PASS;
      if (decl && ts.isVariableDeclaration(decl) && decl.parent && ts.isVariableDeclarationList(decl.parent)
          && decl.parent.parent && (ts.isForOfStatement(decl.parent.parent) || ts.isForInStatement(decl.parent.parent))) return PASS;
    }
    if (ts.isIdentifier(expr)) {
      let sym = checker.getSymbolAtLocation(expr);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
      const decl = sym && sym.valueDeclaration;
      if (decl && (ts.isVariableDeclaration(decl) || ts.isPropertyAssignment(decl)) && decl.initializer) return resolve(decl.initializer, depth + 1);
      if (decl && ts.isShorthandPropertyAssignment(decl)) return resolve(decl.name, depth + 1);
    }
    if (ts.isPropertyAccessExpression(expr)) {
      const sym = checker.getSymbolAtLocation(expr.name);
      const decl = sym && sym.valueDeclaration;
      if (decl && ts.isPropertyAssignment(decl)) return resolve(decl.initializer, depth + 1);
      // A Record-typed object: find the property in its initializer.
      const obj = resolveObject(expr.expression, depth + 1);
      if (obj) {
        const prop = obj.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText().replace(/['"]/g, '') === expr.name.text);
        if (prop) return resolve(prop.initializer, depth + 1);
      }
    }
    return null;
  };
  const resolveObject = (expr, depth) => {
    if (depth > 12) return null;
    let e = expr;
    while (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isSatisfiesExpression?.(e)) e = e.expression;
    if (ts.isObjectLiteralExpression(e)) return e;
    if (ts.isIdentifier(e)) {
      let sym = checker.getSymbolAtLocation(e);
      if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
      const decl = sym && sym.valueDeclaration;
      if (decl && ts.isVariableDeclaration(decl) && decl.initializer) return resolveObject(decl.initializer, depth + 1);
    }
    return null;
  };

  // ---- classifying a value --------------------------------------------
  const externals = new Map();
  const classify = (value, node) => {
    if (value === '' || value.startsWith('#')) return null; // same page
    if (value.startsWith('/')) {
      const p = value.split(/[?#]/)[0].replace(/\{\*\}/g, 'x');
      if (ASSET.test(p)) return null;
      const r = routes.find((r) => r.re.test(p === '' ? '/' : p));
      if (!r) {
        errors.push(`${where(node)}: links to ${value}, which matches no route under src/app`);
        return null;
      }
      const anchor = value.includes('#') ? value.slice(value.indexOf('#') + 1) : null;
      return { to: r.screen.id, anchor };
    }
    const ext = externalNode(value);
    if (ext) {
      if (!externals.has(ext.id)) externals.set(ext.id, { ...ext, examples: new Set() });
      externals.get(ext.id).examples.add(value);
      return { to: ext.id, external: ext.kind };
    }
    errors.push(`${where(node)}: can't tell where ${JSON.stringify(value)} goes`);
    return null;
  };

  // ---- link sites ------------------------------------------------------
  const isHrefName = (name) => name === 'href' || /Href$/.test(name);
  const textOf = (el) => {
    if (!el) return null;
    const parts = [];
    const visit = (n) => {
      if (ts.isJsxText(n)) parts.push(n.getText());
      else if (ts.isJsxExpression(n) && n.expression && (ts.isStringLiteral(n.expression) || ts.isNoSubstitutionTemplateLiteral(n.expression))) parts.push(n.expression.text);
      ts.forEachChild(n, visit);
    };
    if (ts.isJsxElement(el)) el.children.forEach(visit);
    const t = decode(parts.join(' ').replace(/\s+/g, ' ').trim());
    if (t) return t;
    const opening = ts.isJsxElement(el) ? el.openingElement : el;
    const aria = opening.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === 'aria-label');
    return aria && aria.initializer && ts.isStringLiteral(aria.initializer) ? aria.initializer.text : null;
  };
  const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', nbsp: ' ', mdash: '—', ndash: '–', hellip: '…' };
  const decode = (t) => t.replace(/&(#\d+|\w+);/g, (m, e) => e[0] === '#' ? String.fromCodePoint(+e.slice(1)) : ENTITIES[e] ?? m);
  const siteLabel = (node) => {
    if (ts.isJsxAttribute(node)) {
      const opening = node.parent.parent; // attributes → opening/self-closing element
      return textOf(ts.isJsxOpeningElement(opening) ? opening.parent : opening);
    }
    if (ts.isPropertyAssignment(node) && ts.isObjectLiteralExpression(node.parent)) {
      for (const key of ['label', 'cta', 'title']) {
        const p = node.parent.properties.find((x) => ts.isPropertyAssignment(x) && x.name.getText() === key);
        if (p) {
          const v = resolve(p.initializer);
          if (Array.isArray(v) && v.length === 1) return v[0];
        }
      }
    }
    return null;
  };

  // Every JSX element, for following a prop back to where it's set.
  const jsxUses = [];
  for (const sf of sources) {
    const visit = (n) => {
      if (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) jsxUses.push(n);
      ts.forEachChild(n, visit);
    };
    visit(sf);
  }
  const declOf = (id) => {
    let sym = checker.getSymbolAtLocation(id);
    if (sym && sym.flags & ts.SymbolFlags.Alias) sym = checker.getAliasedSymbol(sym);
    return sym && sym.declarations && sym.declarations[0];
  };
  // A value that comes from a component's prop (`{ to }` or `props.to`):
  // the component and the prop's name, or null for any other parameter.
  const propSource = (expr) => {
    const root = rootIdentifier(expr);
    const decl = root && declOf(root);
    if (!decl) return null;
    let prop = null, param = null;
    if (ts.isBindingElement(decl) && ts.isObjectBindingPattern(decl.parent) && ts.isParameter(decl.parent.parent)) {
      prop = (decl.propertyName || decl.name).getText();
      param = decl.parent.parent;
    } else if (ts.isParameter(decl) && ts.isPropertyAccessExpression(root.parent) && root.parent.expression === root) {
      prop = root.parent.name.text;
      param = decl;
    }
    if (!param || param.parent.parameters[0] !== param) return null;
    const fn = param.parent;
    const nameNode = fn.name || (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : null);
    return nameNode ? { prop, component: nameNode } : null;
  };
  const followProp = (valueExpr, kind, depth) => {
    const src = propSource(valueExpr);
    if (!src || isHrefName(src.prop) || depth > 6) return; // href-like props are read where they're set
    const target = declOf(src.component);
    for (const el of jsxUses) {
      if (declOf(el.tagName) !== target) continue;
      const attr = el.attributes.properties.find((a) => ts.isJsxAttribute(a) && a.name.getText() === src.prop);
      const init = attr && attr.initializer;
      const expr = init && (ts.isJsxExpression(init) ? init.expression : init);
      if (expr) addSite(attr, expr, kind, depth + 1);
    }
  };

  const links = [];
  const seen = new Set();
  const addSite = (node, valueExpr, kind, depth = 0) => {
    const values = resolve(valueExpr);
    if (values === PASS) return followProp(valueExpr, kind, depth);
    if (values === null) {
      errors.push(`${where(valueExpr)}: can't resolve ${valueExpr.getText()} to a URL (pass-through props are fine; anything else needs a value in screen-map.notes.yml under hrefs)`);
      return;
    }
    const key = topDecl(node);
    const owners = pagesOf(key);
    if (!owners.size) {
      // Unused code (a component nothing renders) links nowhere.
      return;
    }
    const global = isGlobal(key);
    for (const v of values) {
      const c = classify(v, valueExpr);
      if (!c) continue;
      const k = c.external === 'app' ? 'deeplink' : c.external ? 'external' : kind;
      for (const from of owners) {
        if (from === c.to) continue;
        const id = [from, c.to, k, where(node)].join('|');
        if (seen.has(id)) continue;
        seen.add(id);
        links.push({
          from, to: c.to, kind: k, file: rel(node.getSourceFile().fileName), line: lineOf(node),
          condition: null, label: siteLabel(node), anchor: c.anchor || null, global,
          call: valueExpr.getText().replace(/\s+/g, ' ').slice(0, 140), value: v,
        });
      }
    }
  };
  for (const sf of sources) {
    if (rel(sf.fileName).startsWith('src/components/ui/')) continue; // primitives pass href through
    const visit = (node) => {
      if (ts.isJsxAttribute(node) && isHrefName(node.name.getText()) && node.initializer) {
        const init = node.initializer;
        const expr = ts.isJsxExpression(init) ? init.expression : init;
        if (expr) addSite(node, expr, 'link');
      } else if (ts.isPropertyAssignment(node) && isHrefName(node.name.getText().replace(/['"]/g, ''))) {
        addSite(node, node.initializer, 'link');
      } else if (ts.isCallExpression(node) && node.arguments.length) {
        const callee = node.expression;
        const name = ts.isIdentifier(callee) ? callee.text : ts.isPropertyAccessExpression(callee) ? callee.name.text : null;
        const isRouter = ts.isPropertyAccessExpression(callee) && /router/i.test(callee.expression.getText());
        if (name === 'fetch' || name === 'redirect' || name === 'permanentRedirect' || (isRouter && (name === 'push' || name === 'replace'))) {
          addSite(node, node.arguments[0], KIND_BY_CALL[name] || 'link');
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  // ---- dialogs ---------------------------------------------------------
  for (const sf of sources) {
    const visit = (node) => {
      if (ts.isJsxElement(node) && /^(Alert)?DialogTitle$/.test(node.openingElement.tagName.getText())) {
        for (const id of pagesOf(topDecl(node))) {
          const s = screens.find((x) => x.id === id);
          s.dialogs.push({ kind: 'dialog', title: textOf(node), file: rel(sf.fileName), line: lineOf(node) });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  if (errors.length) throw new ExtractionError([...new Set(errors)].join('\n'));

  for (const ext of externals.values()) {
    screens.push({ id: ext.id, route: null, file: null, line: null, platform: 'web', kind: ext.kind, name: ext.name,
                   examples: [...ext.examples].sort(), previews: [], dialogs: [] });
  }
  // Endpoints nothing links to (a font route loaded by CSS) aren't part of the map.
  const linked = new Set(links.map((l) => l.to));
  const kept = screens.filter((s) => s.kind !== 'endpoint' || linked.has(s.id));
  links.sort((a, b) => (a.from + a.file).localeCompare(b.from + b.file) || a.line - b.line || a.to.localeCompare(b.to));
  return { platform: 'web', root: home.id, screens: kept, links };
}

// ---- CLI ---------------------------------------------------------------
if (import.meta.url === `file://${process.argv[1]}`) {
  const repo = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..');
  const i = process.argv.indexOf('--notes');
  const notes = i > 0 ? JSON.parse(fs.readFileSync(process.argv[i + 1], 'utf8')) : {};
  try {
    process.stdout.write(JSON.stringify(extract(repo, notes), null, 2) + '\n');
  } catch (e) {
    if (e instanceof ExtractionError) {
      process.stderr.write(e.message + '\n');
      process.exit(2);
    }
    throw e;
  }
}
