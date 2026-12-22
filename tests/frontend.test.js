import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, expect } from 'vitest'
import { createFlowX } from '../server.js'
import { api, httpHarness, session } from './http.js'
import { presets, scenarios } from '../frontend/src/landing/examples.ts'
import { waterfallPhases } from '../frontend/src/shared/waterfall.ts'

const read = file => readFileSync(join('frontend',file),'utf8')

test('the shipped shell bootstraps theme before paint and loads only local assets', () => {
  for (const path of ['index.html','dist/index.html']) {
    const text = read(path)
    expect(text).toMatch(/<head>[\s\S]*src="\/assets\/theme.js"[\s\S]*rel="stylesheet"[\s\S]*<\/head>/)
    expect(text).not.toMatch(/<script\b(?![^>]*\bsrc=)|<style\b|\bstyle\s*=|\bon[a-z]+\s*=/i)
    for (const [,asset] of text.matchAll(/(?:src|href)="([^"]+)"/g)) {
      expect(asset).toMatch(/^\/(?!\/)/)
      if (path.startsWith('dist/')) expect(read('dist'+asset).length).toBeGreaterThan(0)
    }
  }
  for (const file of readdirSync('frontend/public',{recursive:true,withFileTypes:true}).filter(f=>f.isFile())) {
    const source = join(file.parentPath,file.name)
    expect(readFileSync(source.replace('frontend/public/', 'frontend/dist/'))).toEqual(readFileSync(source))
  }
})

test('React source avoids HTML injection, executable strings and remote dependencies', () => {
  for (const dir of ['src','public','dist']) {
    for (const file of readdirSync('frontend/'+dir,{recursive:true})) {
      if (!/\.(tsx?|css|html|js|svg)$/.test(file)) continue
      const source = read(join(dir,file))
      expect(source, file).not.toMatch(/fonts\.googleapis\.com|cdn\.|unpkg\.com|jsdelivr\.net|data:image|unsafe-eval|(?:src|href)\s*=\s*["'](?:https?:)?\/\/|(?:url|fetch)\(\s*["']?(?:https?:)?\/\//i)
      // React DOM itself contains framework implementations of DOM operations.
      // Inspect the authored handlers in TSX and the emitted HTML separately.
      if (dir !== 'dist' || !file.endsWith('.js')) {
        expect(source, file).not.toMatch(/dangerouslySetInnerHTML|\b(?:innerHTML|outerHTML|insertAdjacentHTML|eval)\b|javascript:|setAttribute\(\s*['"](?:on\w+|style)['"]|\bon\w+\s*=\s*["']|\bstyle\s*=\s*["']|@import\s*['"](?:https?:)?\/\//i)
      }
    }
  }
})

test('only navigation routes receive the SPA, including authenticated deep links', async () => {
  const service = createFlowX({path:':memory:'})
  const harness = httpHarness()
  try {
    const base = await harness.listen(service.server)
    const html = read('dist/index.html')
    for (const path of ['/', '/signin','/register','/sample','/status/default']) {
      expect((await api(base+path)).data).toBe(html)
    }
    for (const path of ['/assets/missing.js','/missing.css','/fonts/bad.woff2','/status/x.svg','/console/monitors/x.js','/api/missing','/api/not-found/deep']) {
      const response = await api(base+path,null,'GET',{accept:'text/html'})
      expect(response.status, path).toBe(404)
      expect(response.data).not.toBe(html)
    }
    const user = await session(base+'/api')
    const monitor = await user.api(base+'/api/monitors',{name:'Idle',isPaused:true,url:'https://example.test'})
    for (const path of ['/console','/console/monitors/'+monitor.data.id]) {
      const response = await user.api(base+path)
      expect(response.data).toBe(html)
      expect(response.headers['cache-control']).toContain('no-store')
    }
    for (const [path,mime] of [['/assets/app.js',/javascript/],['/fonts/serif.woff2',/^font\/woff2/],['/mark.svg',/^image\/svg/]]) {
      const response = await api(base+path)
      expect(response.headers['content-type']).toMatch(mime)
      expect(response.headers['content-security-policy']).toContain("script-src 'self'; style-src 'self'")
    }
  } finally {
    await service.close()
    await harness.close()
  }
})

test('rendered examples reconcile to exact measured totals and timelines preserve unknowns', () => {
  expect(presets.map(p => p.total)).toEqual([1842,614,198])
  for (const step of [...presets,...scenarios.flatMap(s => s.steps)]) {
    const phases = waterfallPhases(step.timings, step.total)
    expect(phases.reduce((n,p) => n+p.ms, 0)).toBe(step.total)
    expect(phases.reduce((n,p) => n+p.width, 0)).toBeCloseTo(100)
  }
  const rows = waterfallPhases({dns_ms:0,tcp_ms:4,ttfb_ms:6},20)
  expect(rows.map(r=>r.width)).toEqual([0,20,0,30,0])
  expect(rows.map(r=>r.label)).toEqual(['0 ms','4 ms','N/A','6 ms','N/A'])
})
