/*
 * Open a LaTeX file straight from a GitHub repository.
 *
 * Takes a github.com link (a file, a folder or a whole repo), a github.dev or
 * raw.githubusercontent.com link, or "owner/repo/blob/branch/path.tex". Files
 * are read from raw.githubusercontent.com, which allows cross-origin requests
 * and has no rate limit; the GitHub API is used only to list a folder or repo
 * when the link does not name a file. The files named by \input and \include,
 * the .bbl bibliography (or the .bib files) and PNG/JPEG/SVG figures are
 * fetched as well, so the
 * viewer gets one self-contained document, as with an arXiv import.
 *
 * Signed-in browsing uses GitHub's authenticated API for all project files.
 *
 * Works in browsers and in Node 18+ (fetch).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./arxiv.js'), require('./bib.js'), require('./eps.js'));
  else root.TeXglassGitHub = factory(root.TeXglassArxiv, root.TeXglassBib, root.TeXglassEps);
})(typeof self !== 'undefined' ? self : this, function (Arxiv, Bib, Eps) {
  'use strict';

  const RAW = 'https://raw.githubusercontent.com';
  const API = 'https://api.github.com';

  const decodeSeg = (s) => {
    try { return decodeURIComponent(s); } catch (e) { return s; }
  };

  /**
   * Split a link into { owner, repo, kind, rest } or null.
   * kind is 'file' (blob/raw/edit links), 'tree' (a folder) or 'repo';
   * rest holds the segments after blob/tree/…: the branch followed by the path.
   * The branch may itself contain slashes, so it is worked out later.
   */
  function parseUrl(input) {
    let s = String(input || '').trim();
    if (!s) return null;
    s = s.replace(/[?#].*$/, '');
    let raw = false;
    const m = /^(?:https?:\/\/)?(?:www\.)?(github\.com|github\.dev|raw\.githubusercontent\.com)\/(.*)$/i.exec(s);
    if (m) {
      raw = /^raw\./i.test(m[1]);
      s = m[2];
    } else if (/^[a-z]+:/i.test(s) || /^[^/]*\.[a-z]{2,}\//i.test(s)) {
      return null; // some other site
    }
    const segs = s.split('/').filter(Boolean).map(decodeSeg);
    if (segs.length < 2) return null;
    const [owner, repoName] = segs;
    if (!/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repoName)) return null;
    const repo = repoName.replace(/\.git$/, '');
    let rest = segs.slice(2);
    if (raw) {
      if (rest[0] === 'refs' && rest[1] === 'heads') rest = rest.slice(2);
      return rest.length >= 2 ? { owner, repo, kind: 'file', rest } : null;
    }
    if (!rest.length) return { owner, repo, kind: 'repo', rest: [] };
    const what = rest[0];
    if ((what === 'blob' || what === 'raw' || what === 'edit') && rest.length >= 3) return { owner, repo, kind: 'file', rest: rest.slice(1) };
    if (what === 'tree' && rest.length >= 2) return { owner, repo, kind: 'tree', rest: rest.slice(1) };
    return null;
  }

  /** Every way to split rest into a branch and a path, shortest branch first. */
  function splits(rest) {
    const out = [];
    for (let i = 1; i < rest.length; i++) out.push({ ref: rest.slice(0, i).join('/'), path: rest.slice(i).join('/') });
    return out;
  }

  const encodePath = (p) => p.split('/').map(encodeURIComponent).join('/');
  // A ref known to be a branch or a tag, spelled so GitHub's commits API cannot
  // resolve a same-named other ref instead (heads/<name>, tags/<name>).
  const lookupRef = (exact) => exact.refKind === 'branch' ? 'heads/' + exact.ref : exact.refKind === 'tag' ? 'tags/' + exact.ref : exact.ref;
  const dirOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');

  function normalize(p, keepParents = false) {
    const out = [];
    for (const part of p.split('/')) {
      if (part === '..') {
        if (out.length && out[out.length - 1] !== '..') out.pop();
        else if (keepParents) out.push(part);
      }
      else if (part && part !== '.') out.push(part);
    }
    return out.join('/');
  }

  /** Links for a file: where to view and edit it on GitHub, and in github.dev. */
  function links(owner, repo, ref, path) {
    const tail = `${owner}/${repo}/%s/${encodePath(ref)}/${encodePath(path)}`;
    return {
      view: `https://github.com/${tail.replace('%s', 'blob')}`,
      edit: `https://github.com/${tail.replace('%s', 'edit')}`,
      dev: `https://github.dev/${tail.replace('%s', 'blob')}`,
    };
  }

  const IMAGE_TYPES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml', webp: 'image/webp' };
  const IMAGE_EXTS = ['', '.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp'];
  const TEX_EXT = /\.(tex|ltx|latex)$/i;

  /** Read repositories and files in the browser with a fine-grained token. */
  function connect(token, options) {
    const credential = String(token || '').trim();
    if (!/^github_pat_[\w]+$/.test(credential)) throw new Error('Enter a fine-grained GitHub personal access token.');
    return apiSession(credential, options);
  }

  function apiSession(credential, { fetch: doFetch = fetch } = {}) {
    async function request(path, signal, as = 'json', missingOk = false) {
      const res = await doFetch(API + path, {
        headers: {
          // 'object': a path's kind and size without its text (works for files over 1 MB too)
          Accept: as === 'json' ? 'application/vnd.github+json' : as === 'object' ? 'application/vnd.github.object+json' : 'application/vnd.github.raw+json',
          ...(credential ? { Authorization: 'Bearer ' + credential } : {}),
        },
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        signal,
      });
      // e.auth: the token itself was refused (expired, revoked, not allowed here);
      // e.status 401: GitHub no longer accepts it at all (expired or revoked)
      const refused = (msg) => Object.assign(new Error(msg), { auth: true, status: res.status });
      if (res.status === 401) throw refused('GitHub could not authenticate this token. Reconnect with a valid token.');
      if (res.status === 403 || res.status === 429) {
        // Without a token every 403 is a limit (GitHub's secondary limits send no remaining count).
        if (!credential || res.status === 429 || res.headers.get('x-ratelimit-remaining') === '0') {
          throw Object.assign(new Error('GitHub’s rate limit was reached. Try again later or connect a GitHub token.'), { limited: true });
        }
        throw refused('GitHub denied access. Check the token’s repository selection, Contents read permission and any organization approval.');
      }
      // 422: a branch, tag or commit that does not exist (asked for by name in a link)
      if (res.status === 404 || (missingOk && res.status === 422)) return null;
      if (!res.ok) throw new Error(`GitHub returned ${res.status}.`);
      return as === 'json' || as === 'object' ? res.json() : as === 'blob' ? res.blob() : res.text();
    }

    /**
     * Whether a ref name that resolved to `sha` is a branch or a tag, learned
     * once so a later rate-limited open can read the right raw namespace.
     * undefined when it cannot tell (both exist, or GitHub would not say).
     */
    async function refKindOf(repo, ref, sha, signal) {
      if (/^[0-9a-f]{40}$/i.test(ref)) return undefined;
      try {
        const head = await request(repoPath(repo) + '/git/ref/heads/' + encodePath(ref), signal, 'json', true);
        const tag = await request(repoPath(repo) + '/git/ref/tags/' + encodePath(ref), signal, 'json', true);
        if (head?.object?.sha === sha && !tag) return 'branch';
        if (!head && tag) return 'tag';
      } catch (e) { /* rate-limited or offline: stay unknown */ }
      return undefined;
    }

    async function pages(path, signal) {
      const results = [];
      const separator = path.includes('?') ? '&' : '?';
      for (let page = 1; ; page++) {
        const items = await request(`${path}${separator}per_page=100&page=${page}`, signal);
        if (!Array.isArray(items)) throw new Error('GitHub could not list these items. Check the token’s repository access.');
        results.push(...items);
        if (items.length < 100) return results;
      }
    }

    const repoPath = (repo) => '/repos/' + encodePath(repo.full_name);
    const readTree = (repo, sha, signal, recursive = false) =>
      request(`${repoPath(repo)}/git/trees/${encodeURIComponent(sha)}${recursive ? '?recursive=1' : ''}`, signal);

    return {
      repositories: (signal) => pages('/user/repos?sort=full_name', signal),
      branches: (repo, signal) => pages(repoPath(repo) + '/branches', signal),
      async snapshot(repo, branch, signal) {
        const commit = await request(repoPath(repo) + '/git/commits/' + encodeURIComponent(branch.commit.sha), signal);
        if (!commit || !commit.tree) throw new Error('GitHub could not open this branch. Check the token’s Contents read permission.');
        return { ref: branch.name, commit: branch.commit.sha, tree: commit.tree.sha };
      },
      async folder(repo, tree, signal) {
        const data = await readTree(repo, tree, signal);
        if (!data) throw new Error('GitHub could not open this folder. Check the token’s repository access.');
        const entries = data.tree.filter((e) => e.type === 'tree' || (e.type === 'blob' && TEX_EXT.test(e.path)));
        entries.sort((a, b) => Number(b.type === 'tree') - Number(a.type === 'tree') || a.path.localeCompare(b.path));
        return { entries, truncated: data.truncated };
      },
      /**
       * Open a link or owner/repo the way the public importer does, but through
       * the token, so private repositories open too: a file link opens that file,
       * a folder or repository its main .tex file, all from one commit.
       * Resolves to { repo, file }, or null when this token cannot see the
       * repository (it may be public: open it without the token then).
       * exact identifies a file already opened from a known ref, for refresh.
       */
      async openLink(input, signal, exact = null) {
        const loc = parseUrl(input);
        if (!loc) throw new Error('That does not look like a link to a GitHub repository or file.');
        const repo = await request(`/repos/${encodeURIComponent(loc.owner)}/${encodeURIComponent(loc.repo)}`, signal);
        if (!repo) return null;
        const commitOf = (ref) => request(`${repoPath(repo)}/commits/${encodeURIComponent(ref)}`, signal, 'json', true);
        let snapshot = null;
        let path = '';
        if (loc.kind === 'repo') {
          const c = await commitOf(repo.default_branch);
          if (c) snapshot = { ref: repo.default_branch, commit: c.sha, tree: c.commit.tree.sha };
        } else {
          // the branch may hold slashes: try each split, shortest branch first
          const options = exact ? [exact] : splits(loc.rest);
          if (loc.kind === 'tree') options.push({ ref: loc.rest.join('/'), path: '' });
          for (const o of options) {
            const c = await commitOf(o === exact ? lookupRef(exact) : o.ref);
            // a shorter tag or branch may exist too (draft vs draft/review):
            // take the split only if the commit has a file (blob link) or a
            // folder (tree link) at that path
            const want = loc.kind === 'file' ? 'file' : 'dir';
            const at = c && o.path ? await request(`${repoPath(repo)}/contents/${encodePath(o.path)}?ref=${encodeURIComponent(c.sha)}`, signal, 'object', true) : null;
            if (c && (!o.path || (at && at.type === want))) {
              snapshot = { ref: o.ref, commit: c.sha, tree: c.commit.tree.sha };
              path = o.path;
              break;
            }
          }
        }
        if (!snapshot) throw new Error(`Could not find that branch in ${repo.full_name}.`);
        if (loc.kind !== 'file') {
          const listing = await readTree(repo, snapshot.tree, signal, true);
          if (!listing) throw new Error(`Could not list ${repo.full_name}. Check the token’s Contents read permission.`);
          const prefix = path ? path + '/' : '';
          const texPaths = (listing.tree || []).filter((e) => e.type === 'blob' && e.path.startsWith(prefix) && TEX_EXT.test(e.path)).map((e) => e.path);
          if (!texPaths.length) {
            throw new Error(listing.truncated
              ? `${repo.full_name} is too large for GitHub to list in full. Open the link to the .tex file itself, or use Browse my GitHub repositories.`
              : `There is no .tex file in ${repo.full_name}${path ? '/' + path : ''}.`);
          }
          const texts = {};
          for (const p of rankMain(texPaths, prefix)) {
            const t = await request(`${repoPath(repo)}/contents/${encodePath(p)}?ref=${encodeURIComponent(snapshot.commit)}`, signal, 'text');
            if (t != null) texts[p] = t;
          }
          path = Arxiv.pickMain(texts);
          if (!path) throw new Error(`Could not read the .tex files in ${repo.full_name}.`);
        }
        const file = await this.open(repo, snapshot, path, signal);
        // Whether the ref is a branch or a tag: known, the default branch, or learned once.
        file.refKind = exact?.refKind || (loc.kind === 'repo' ? 'branch' : await refKindOf(repo, snapshot.ref, snapshot.commit, signal));
        return { repo, file };
      },
      async openPublicFile(input, exact, signal) {
        const loc = parseUrl(input);
        if (loc?.kind !== 'file' || !exact?.ref || !exact.path || loc.rest.join('/') !== exact.ref + '/' + exact.path) {
          throw new Error('The GitHub link does not match the selected branch and file.');
        }
        // Anonymous branch resolution costs one API request. Read the whole
        // project from the immutable raw commit, never from a split URL.
        const repo = { full_name: loc.owner + '/' + loc.repo, private: false };
        let commit;
        try {
          commit = await request(repoPath(repo) + '/commits/' + encodeURIComponent(lookupRef(exact)), signal, 'json', true);
        } catch (e) {
          if (signal?.aborted || (!e.limited && !(e instanceof TypeError))) throw e;
          // Anonymous API requests run out fast on a shared network. Raw files
          // have no such limit. Read them by full ref name, never by a plain
          // "branch/path" URL that a shorter branch or tag could also spell
          // (refs/heads/x and refs/heads/x/y cannot both exist in git), and only
          // in the namespace the ref is known to live in: a same-named branch
          // and tag are two different sources. Unknown: do not guess.
          const sha = /^[0-9a-f]{40}$/i.test(exact.ref);
          const space = sha ? '' : exact.refKind === 'branch' ? 'refs/heads/' : exact.refKind === 'tag' ? 'refs/tags/' : null;
          if (space == null) throw e;
          const file = await importFile(input, { fetch: doFetch, selected: { ...exact, rawCommit: space + exact.ref, tree: () => null } });
          file.refKind = exact.refKind;
          return { repo, file };
        }
        if (!/^[0-9a-f]{40}$/i.test(commit?.sha || '')) throw new Error('Could not find the selected GitHub branch or commit.');
        const file = await importFile(input, {
          fetch: doFetch,
          selected: {
            ...exact,
            rawCommit: commit.sha,
            tree: () => commit.commit?.tree?.sha ? readTree(repo, commit.commit.tree.sha, signal, true) : null,
          },
        });
        file.refKind = exact.refKind || await refKindOf(repo, exact.ref, commit.sha, signal);
        return { repo, file };
      },
      open(repo, snapshot, path, signal) {
        return importFile(repo.full_name, {
          selected: {
            ref: snapshot.ref,
            path,
            read: (p, as) => request(`${repoPath(repo)}/contents/${encodePath(p)}?ref=${encodeURIComponent(snapshot.commit)}`, signal, as || 'text'),
            tree: () => readTree(repo, snapshot.tree, signal, true),
          },
        });
      },
    };
  }

  // \input-like commands and figures, skipping comments.
  const INPUTS = /(^|[^\\])%.*$|\\(?:input|include|subfile)\s*\{([^}]*)\}|\\(?:sub)?import\s*\{([^}]*)\}\s*\{([^}]*)\}|\\input\s+([^\s{}\\%]+)/gm;
  const FIGURES = /(^|[^\\])%.*$|\\includegraphics\*?\s*(?:\[[^\]]*\]\s*)?\{([^}]*)\}/gm;

  /**
   * Fetch a file, its inputs, bibliography and figures.
   * options: { fetch, fresh, maxFiles (default 60), maxImages (default 40) }.
   * Returns { name, source, images: { path: Blob }, owner, repo, ref, path, links, files }.
   */
  /** The likeliest main files among texPaths (under prefix), at most 8, best first. */
  function rankMain(texPaths, prefix) {
    return texPaths
      .map((p) => ({ p, score: (/^(main|ms|paper|article|thesis|arxiv)\.tex$/i.test(p.split('/').pop()) ? 2 : 0) - p.slice(prefix.length).split('/').length }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 8)
      .map((x) => x.p);
  }

  async function importFile(input, options) {
    options = options || {};
    const doFetch = options.fetch || fetch;
    const loc = parseUrl(input);
    if (!loc) throw new Error('That does not look like a link to a GitHub repository or file.');
    const { owner, repo } = loc;
    const selected = options.selected;
    const where = `${owner}/${repo}`;

    // A manual refresh should bypass both the browser cache and the raw CDN's
    // cached branch URL. Use the same cache key suffix for all files in this pull.
    const fresh = options.fresh ? `?texglass_refresh=${Date.now()}` : '';
    const rawUrl = (ref, path) => `${RAW}/${owner}/${repo}/${encodePath(ref)}/${encodePath(path)}${fresh}`;
    const get = async (url, as) => {
      let res;
      try {
        res = await doFetch(url, fresh ? { cache: 'no-store' } : undefined);
      } catch (e) {
        throw new Error(`Could not reach GitHub (${e.message}). Check your connection.`);
      }
      if (res.status === 404) return null;
      if (res.status === 403 || res.status === 429) {
        const api = /api\.github/.test(url);
        const e = new Error(api
          ? 'GitHub limits how often a repository can be listed without signing in. Wait a few minutes, or open the .tex file itself on GitHub and use that link.'
          : `GitHub refused the request (${res.status}).`);
        e.limited = api;
        throw e;
      }
      if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
      return as === 'json' || as === 'object' ? res.json() : as === 'blob' ? res.blob() : res.text();
    };
    const readFile = (ref, path, as) => selected?.read
      ? selected.read(path, as)
      : get(rawUrl(selected?.rawCommit || ref, path), as);

    let ref = null;
    let mainPath = null;
    let mainText = null;

    if (selected) {
      ref = selected.ref;
      mainPath = selected.path;
      mainText = await readFile(ref, mainPath);
      if (mainText == null) throw Object.assign(new Error(selected.rawCommit
        ? 'Could not read this file on the selected GitHub branch.'
        : 'GitHub could not read this file. Check the token’s repository access.'), { missing: true });
    } else if (loc.kind === 'file') {
      // raw.githubusercontent.com takes branch and path joined by "/", so a
      // branch with slashes needs no special care: any split gives the same URLs.
      ref = loc.rest[0];
      mainPath = loc.rest.slice(1).join('/');
      mainText = await readFile(ref, mainPath);
      if (mainText == null) throw new Error(`Could not open that file. ${where} may be private, or the file was moved or renamed.`);
    } else {
      // A folder or a whole repo: list it and pick the main .tex file.
      let tree = null;
      let dir = '';
      try {
        if (loc.kind === 'repo') {
          const info = await get(`${API}/repos/${owner}/${repo}`, 'json');
          if (!info) throw new Error(`Could not find ${where}. It may be private, or the name is misspelt.`);
          ref = info.default_branch;
          tree = await get(`${API}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, 'json');
        } else {
          const options = loc.rest.length === 1 ? [{ ref: loc.rest[0], path: '' }] : splits(loc.rest).concat([{ ref: loc.rest.join('/'), path: '' }]);
          for (const c of options) {
            tree = await get(`${API}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(c.ref)}?recursive=1`, 'json');
            if (tree) {
              ref = c.ref;
              dir = c.path;
              break;
            }
          }
        }
      } catch (e) {
        if (!e.limited) throw e;
        // GitHub allows few listings an hour without signing in, and a shared
        // network soon uses them up: guess the main file from raw files instead.
        if (loc.kind === 'repo') ref = 'HEAD';
        else {
          ref = loc.rest[0];
          dir = loc.rest.slice(1).join('/');
        }
        const guess = await guessMain(dir);
        if (!guess) throw e;
        mainPath = guess.path;
        mainText = guess.text;
      }
      if (mainPath == null) {
        if (!tree) throw new Error(`Could not list ${where}. It may be private.`);
        const prefix = dir ? dir + '/' : '';
        const texPaths = (tree.tree || [])
          .filter((e) => e.type === 'blob' && e.path.startsWith(prefix) && /\.(tex|ltx|latex)$/i.test(e.path))
          .map((e) => e.path);
        // A very large repo (such as openai/math) is listed only in part, so the
        // folder may be missing from the listing: guess from raw files instead.
        const guess = !texPaths.length && tree.truncated ? await guessMain(dir) : null;
        if (guess) {
          mainPath = guess.path;
          mainText = guess.text;
        } else {
          if (!texPaths.length) throw new Error(`There is no .tex file in ${where}${dir ? '/' + dir : ''}.`);
          // Read the likeliest few and let the arXiv chooser pick the one with \documentclass.
          const texts = {};
          for (const p of rankMain(texPaths, prefix)) {
            const t = await readFile(ref, p);
            if (t != null) texts[p] = t;
          }
          mainPath = Arxiv.pickMain(texts);
          if (!mainPath) throw new Error(`Could not read the .tex files in ${where}.`);
          mainText = texts[mainPath];
        }
      }
    }

    /**
     * Without a listing of the repo: the main .tex file in `dir` (or below it),
     * found by reading the .tex files and folders its README links to, then the
     * usual names, as { path, text }, or null.
     */
    async function guessMain(dir) {
      const at = (p) => normalize((dir ? dir + '/' : '') + p);
      const cands = [];
      const add = (p) => { if (!cands.includes(p)) cands.push(p); };
      const inFolder = (f, names) => names.forEach((n) => add(at((f ? f.replace(/\/?$/, '/') : '') + n + '.tex')));
      let readme = null;
      for (const n of ['README.md', 'readme.md', 'README.markdown']) {
        readme = await readFile(ref, at(n)).catch(() => null);
        if (readme != null) break;
      }
      if (readme) {
        for (const m of readme.matchAll(/\]\(\s*<?([^)\s#>]+)|href\s*=\s*"([^"#]+)"/g)) {
          let link = decodeSeg(m[1] || m[2]).replace(/^\.\//, '');
          if (/^[a-z]+:|^\/\//i.test(link)) {
            // a link to a file of this same repo, written out in full
            const l = parseUrl(link);
            if (!l || l.owner !== owner || l.repo !== repo || l.kind === 'repo') continue;
            link = l.rest.slice(1).join('/');
            if (dir) { if (!link.startsWith(dir + '/')) continue; link = link.slice(dir.length + 1); }
          }
          if (/\.(tex|ltx)$/i.test(link)) add(at(link));
          else if (/\.pdf$/i.test(link)) add(at(link.replace(/\.pdf$/i, '.tex'))); // the source of a PDF it links to
          else if (!/\.[a-z0-9]+$/i.test(link.replace(/\/$/, ''))) inFolder(link, ['main', link.replace(/\/$/, '').split('/').pop()].concat(MAIN_NAMES));
        }
      }
      inFolder('', MAIN_NAMES);
      for (const f of ['paper', 'manuscript', 'tex', 'latex', 'src', 'draft', 'thesis', 'notes', 'doc', 'docs']) inFolder(f, ['main', f]);
      const isMain = (t) => {
        const body = t && stripComments(t);
        return body && /\\documentclass/.test(body) && !/\\documentclass\s*\[[^\]]*\]\s*\{subfiles\}/.test(body);
      };
      const list = cands.slice(0, 80);
      for (let i = 0; i < list.length; i += 8) {
        const batch = list.slice(i, i + 8);
        const texts = await Promise.all(batch.map((p) => readFile(ref, p).catch(() => null)));
        const k = texts.findIndex(isMain);
        if (k >= 0) return { path: batch[k], text: texts[k] };
      }
      return null;
    }

    const fix = (t) => (t == null ? null : t.replace(/\r\n?/g, '\n'));
    // .tex files by path in the repo: a promise of the text, or of null if there is none.
    const repoTexts = new Map([[mainPath, Promise.resolve(fix(mainText))]]);
    const fetchRepoTex = (p) => {
      if (!repoTexts.has(p)) repoTexts.set(p, readFile(ref, p).then(fix, selected || fresh ? undefined : () => null));
      return repoTexts.get(p);
    };
    const maxFiles = options.maxFiles || 60;

    /**
     * Fetch a main file and everything it pulls in. Lookups are relative to
     * the main file's folder; keys are full paths within the repository.
     * Returns { name, texFiles, missing, full(rel) -> repo path }.
     */
    const crawl = async (rootPath) => {
      const base = dirOf(rootPath);
      const full = (rel) => normalize((base ? base + '/' : '') + rel);
      const name = rootPath.split('/').pop();
      const texFiles = { [rootPath]: await fetchRepoTex(rootPath) };
      const missing = [];
      const claimed = new Set([rootPath]);
      const fetchTex = async (rel) => {
        const relName = rel.trim().replace(/^"|"$/g, '');
        if (!relName) return;
        // Join before normalizing: ../shared must resolve above the main
        // file's folder, not to a shadowing file below it.
        const path = full(relName);
        if (!path || claimed.has(path) || claimed.size >= maxFiles) return;
        claimed.add(path);
        for (const ext of TEX_EXT.test(path) ? [''] : ['.tex', '']) {
          const t = await fetchRepoTex(path + ext);
          if (t != null) {
            texFiles[path + ext] = t;
            await scan(t);
            return;
          }
        }
        missing.push(relName);
      };
      const scan = (text) => Promise.all(inputNames(text).map(fetchTex));
      await scan(texFiles[rootPath]);
      return { name, texFiles, missing, full };
    };

    // A chapter opened on its own is shown as part of the whole document.
    const opened = mainPath;
    let project = null;
    if ((selected || loc.kind === 'file') && options.findRoot !== false) {
      const root = await findRoot(mainPath, fix(mainText));
      if (root) {
        mainPath = root.path;
        project = root.project || (await crawl(mainPath));
      }
    }
    if (!project) project = await crawl(mainPath);
    const { name, texFiles, missing, full } = project;

    const all = () => Object.values(texFiles).join('\n');

    // A .bbl next to the main file, if one was committed.
    if (!/\\begin\s*\{(thebibliography|bibdiv|biblist)\}/.test(all()) && /\\(bibliography|printbibliography)\b/.test(all())) {
      const bblName = name.replace(/\.[^.]+$/, '') + '.bbl';
      const bbl = await readFile(ref, full(bblName));
      if (bbl != null) texFiles[full(bblName)] = bbl;
      // No .bbl (it is rarely committed): the .bib files, from which the viewer builds one.
      if (bbl == null && Bib) {
        for (const n of Bib.bibResources(all()).slice(0, 10)) {
          const rel = /\.bib$/i.test(n) ? n : n + '.bib';
          const path = full(rel);
          if (texFiles[path] != null) continue;
          const t = await readFile(ref, path);
          if (t != null) texFiles[path] = t.replace(/\r\n?/g, '\n');
        }
      }
    }
    const starts = {};
    const source = Arxiv.flatten(mainPath, texFiles, { starts });
    // Where the file that was opened begins in the document, if it is not the main file.
    let start = null;
    if (opened !== mainPath) {
      if (Object.hasOwn(starts, opened)) start = starts[opened];
    }

    // Figures.
    const images = {};
    const maxImages = options.maxImages || 40;
    const dirs = [''];
    const gp = /\\graphicspath\s*\{((?:\s*,?\s*\{[^}]*\})+)\s*\}/.exec(stripComments(source));
    if (gp) for (const m of gp[1].matchAll(/\{([^}]*)\}/g)) dirs.push(m[1].replace(/\/?$/, '/'));
    const figures = [];
    source.replace(FIGURES, (m, pre, arg) => {
      if (pre === undefined && arg && !figures.includes(arg.trim())) figures.push(arg.trim());
      return m;
    });
    for (const fig of figures.slice(0, maxImages)) {
      const clean = fig.replace(/^\.\//, '');
      search: for (const d of dirs) {
        // Keep any leading ../ in the map key and until full() has
        // joined the path to the main file's folder.
        const rel = normalize(d + clean, true);
        const noExt = rel.replace(/\.(pdf|eps|ps)$/i, '');
        const stems = noExt === rel ? [rel] : [noExt];
        for (const stem of stems) {
          const hasExt = /\.(png|jpe?g|gif|svg|webp)$/i.test(stem);
          for (const ext of hasExt ? [''] : IMAGE_EXTS.slice(1)) {
            const p = stem + ext;
            const blob = await readFile(ref, full(p), 'blob');
            if (blob) {
              const type = IMAGE_TYPES[(p.split('.').pop() || '').toLowerCase()];
              images[p] = type && blob.type !== type ? new Blob([blob], { type }) : blob;
              break search;
            }
          }
        }
        // an .eps figure, drawn as SVG
        const isEps = /\.(eps|ps)$/i.test(rel);
        if (Eps && (isEps || !/\.[a-z]+$/i.test(rel))) {
          for (const p of isEps ? [rel] : [rel + '.eps']) {
            const blob = await readFile(ref, full(p), 'blob');
            if (!blob) continue;
            const r = Eps.toSvg(Arxiv.latin1(new Uint8Array(await blob.arrayBuffer())));
            if (r) { images[p] = new Blob([r.svg], { type: 'image/svg+xml' }); break search; }
          }
        }
        // a .pdf figure, drawn in the viewer by src/pdf.js
        const isPdf = /\.pdf$/i.test(rel);
        if (isPdf || !/\.[a-z]+$/i.test(rel)) {
          for (const p of isPdf ? [rel] : [rel + '.pdf']) {
            const blob = await readFile(ref, full(p), 'blob');
            if (blob) { images[p] = new Blob([blob], { type: 'application/pdf' }); break search; }
          }
        }
      }
    }

    return {
      name,
      source,
      images,
      owner,
      repo,
      ref,
      path: mainPath,
      opened,
      start,
      links: links(owner, repo, ref, opened),
      files: Object.keys(texFiles),
      missing,
    };

    /**
     * The main file of the document `file` belongs to, as { path, project? },
     * or null if `file` is the main file itself (or none was found):
     *  - the file named by a "% !TEX root = …" line near the top;
     *  - for a subfile, the file in \documentclass[main.tex]{subfiles};
     *  - for a file with no \documentclass, the nearest .tex file with one,
     *    in its folder or a folder above, that pulls it in (perhaps through
     *    other files). `project` is then that file's crawl, to reuse.
     */
    async function findRoot(file, text) {
      const head = text.split('\n', 30).join('\n');
      const magic = /^\s*%\s*!\s*TEX\s+root\s*=\s*(.+?)\s*$/im.exec(head);
      const body = stripComments(text);
      const sub = /\\documentclass\s*\[([^\]]*)\]\s*\{subfiles\}/.exec(body);
      const named = magic ? magic[1] : sub && sub[1].trim() ? sub[1].trim() : null;
      if (named) {
        const dir = dirOf(file);
        const p = normalize((dir ? dir + '/' : '') + named);
        for (const cand of /\.(tex|ltx)$/i.test(p) ? [p] : [p + '.tex', p]) {
          if (cand !== file && (await fetchRepoTex(cand)) != null) return { path: cand };
        }
        return null;
      }
      if (/\\documentclass/.test(body)) return null;

      // The folders to look in: the file's own, then each one above it.
      const dirs = [];
      for (let d = dirOf(file); ; d = dirOf(d)) {
        dirs.push(d);
        if (!d) break;
      }
      const inDir = (p) => dirOf(p);
      let cands = null;
      try {
        const tree = selected ? await selected.tree() : await get(`${API}/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, 'json');
        if (tree && tree.tree) {
          cands = tree.tree
            .filter((e) => e.type === 'blob' && TEX_EXT.test(e.path) && e.path !== file && dirs.includes(inDir(e.path)))
            .map((e) => e.path);
        }
      } catch (e) {
        cands = null; // rate-limited: guess the usual names instead
      }
      if (!cands) {
        cands = [];
        for (const d of dirs.slice(0, 4)) for (const n of MAIN_NAMES) cands.push((d ? d + '/' : '') + n + '.tex');
      }
      const rank = (p) => dirs.indexOf(inDir(p)) * 10 - (MAIN_NAMES.includes(p.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase()) ? 1 : 0);
      cands.sort((a, b) => rank(a) - rank(b));
      cands = cands.slice(0, 40);
      const texts = await Promise.all(cands.map(fetchRepoTex));
      const mains = cands.filter((p, i) => {
        const t = texts[i] && stripComments(texts[i]);
        return t && /\\documentclass/.test(t) && !/\\documentclass\s*\[[^\]]*\]\s*\{subfiles\}/.test(t);
      });
      for (const cand of mains.slice(0, 4)) {
        const project = await crawl(cand);
        if (Object.hasOwn(project.texFiles, file)) return { path: cand, project };
      }
      return null;
    }
  }

  const MAIN_NAMES = ['main', 'paper', 'thesis', 'ms', 'article', 'book', 'notes', 'root', 'master', 'manuscript', 'dissertation', 'report', 'index'];
  const stripComments = (t) => t.replace(/(^|[^\\])%.*$/gm, '$1');

  /** The files a text names with \input, \include, \subfile or \import. */
  function inputNames(text) {
    const names = [];
    text.replace(INPUTS, (m, pre, arg, impDir, impFile, bare) => {
      if (pre !== undefined) return m;
      names.push(arg !== undefined ? arg : impFile !== undefined ? impDir.replace(/\/?$/, '/') + impFile : bare);
      return m;
    });
    return names;
  }

  /**
   * A bookmarklet that opens the GitHub page being viewed in TeXglass at viewerUrl.
   */
  function bookmarklet(viewerUrl) {
    const target = String(viewerUrl).replace(/[?#].*$/, '');
    return `javascript:(function(){window.open(${JSON.stringify(target + '?gh=')}+encodeURIComponent(location.href),'_blank')})()`;
  }

  /**
   * Search public repositories that hold LaTeX (GitHub's language:TeX), best match first.
   * options: { fetch, page (from 1), perPage (default 20), anyLanguage }.
   * Returns { results: [{ owner, repo, name, description, stars, updated, url }], total, more, anyLanguage }
   * (anyLanguage: nothing matched among LaTeX repositories, so these are any repositories).
   * Without signing in GitHub allows about ten searches a minute.
   */
  async function search(query, options) {
    options = options || {};
    const doFetch = options.fetch || fetch;
    const page = options.page || 1;
    const perPage = options.perPage || 20;
    const q = String(query || '').trim();
    if (!q) return { results: [], total: 0, more: false };
    // LaTeX repositories first; if none match, any repository (its LaTeX may not be its main language).
    const anyLanguage = !!options.anyLanguage;
    const url = `${API}/search/repositories?q=${encodeURIComponent(anyLanguage ? q : q + ' language:TeX')}&per_page=${perPage}&page=${page}`;
    let res;
    try {
      res = await doFetch(url, { headers: { Accept: 'application/vnd.github+json' } });
    } catch (e) {
      throw new Error(`Could not reach GitHub (${e.message}). Check your connection.`);
    }
    if (res.status === 403 || res.status === 429) {
      throw new Error('GitHub allows only a few searches a minute without signing in. Wait a minute and try again.');
    }
    if (res.status === 422) return { results: [], total: 0, more: false };
    if (!res.ok) throw new Error(`GitHub answered ${res.status}.`);
    const data = await res.json();
    const items = Array.isArray(data.items) ? data.items : [];
    const results = items.map((r) => ({
      owner: (r.owner && r.owner.login) || String(r.full_name || '').split('/')[0],
      repo: r.name,
      name: r.full_name,
      description: r.description || '',
      stars: r.stargazers_count || 0,
      updated: r.pushed_at || r.updated_at || '',
      url: r.html_url || `https://github.com/${r.full_name}`,
    }));
    if (!results.length && page === 1 && !anyLanguage) return search(q, Object.assign({}, options, { anyLanguage: true }));
    const total = Math.min(data.total_count || 0, 1000); // GitHub serves the first 1000 only
    return { results, total: data.total_count || 0, more: page * perPage < total && items.length === perPage, anyLanguage };
  }

  /** Reopen a known file in a public repo without needing a saved GitHub token. */
  async function openExactPublic(input, exact, options) {
    return apiSession('', options).openPublicFile(input, exact);
  }

  return { parseUrl, splits, importFile, links, bookmarklet, search, connect, openExactPublic };
});
