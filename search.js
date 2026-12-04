(function() {
  'use strict';

  function normalize(text) {
    return String(text || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
  }
  function termsOf(query) {
    return normalize(query).split(' ').filter(function(term, i, terms) {
      return term && terms.indexOf(term) === i;
    });
  }
  function prepare(record) {
    return { r: record, fields: ['t', 'd', 'k', 'b'].map(function(key) { return normalize(record[key]); }) };
  }
  function scoreOf(entry, terms) {
    var weights = [100, 40, 30, 10], score = 0;
    for (var i = 0; i < terms.length; i++) {
      var termScore = 0;
      for (var j = 0; j < entry.fields.length; j++) {
        if (entry.fields[j].indexOf(terms[i]) >= 0) termScore += weights[j];
      }
      if (!termScore) return 0;
      score += termScore;
    }
    return score;
  }
  function findHits(entries, query) {
    var terms = termsOf(query);
    if (!terms.length) return [];
    return entries.filter(function(entry) {
      return /^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*\.html$/i.test(entry.r.u || '');
    }).map(function(entry) { return { r: entry.r, s: scoreOf(entry, terms) }; })
      .filter(function(hit) { return hit.s > 0; })
      .sort(function(a, b) { return b.s - a.s || a.r.u.localeCompare(b.r.u); });
  }
  function esc(text) {
    return String(text).replace(/[&<>"']/g, function(c) {
      return { '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c];
    });
  }
  function highlight(text, terms) {
    var value = String(text), lower = value.toLowerCase(), ranges = [];
    terms.forEach(function(term) {
      var start = lower.indexOf(term);
      while (start >= 0) {
        ranges.push([start, start + term.length]);
        start = lower.indexOf(term, start + term.length);
      }
    });
    ranges.sort(function(a, b) { return a[0] - b[0]; });
    var merged = [];
    ranges.forEach(function(range) {
      var last = merged[merged.length - 1];
      if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]);
      else merged.push(range);
    });
    var html = '', cursor = 0;
    merged.forEach(function(range) {
      html += esc(value.slice(cursor, range[0])) + '<mark>' + esc(value.slice(range[0], range[1])) + '</mark>';
      cursor = range[1];
    });
    return html + esc(value.slice(cursor));
  }
  function excerpt(text, terms) {
    var value = String(text), lower = value.toLowerCase(), first = -1;
    terms.forEach(function(term) {
      var at = lower.indexOf(term);
      if (at >= 0 && (first < 0 || at < first)) first = at;
    });
    var start = Math.max(0, first - 30), end = Math.min(value.length, start + 110);
    return (start ? '…' : '') + highlight(value.slice(start, end), terms) + (end < value.length ? '…' : '');
  }

  // Keep the matching and escaping functions independently testable.
  if (typeof module === 'object' && module.exports) {
    module.exports = { normalize: normalize, termsOf: termsOf, prepare: prepare, findHits: findHits, highlight: highlight };
  }
  if (typeof document === 'undefined') return;
  var input = document.getElementById('site-search-input');
  var results = document.getElementById('site-search-results');
  var header = document.querySelector('header');
  if (!input || !results || !header) return;

  var index = null, loading = null, timer = null, revision = 0, composing = false, opener = null;
  var dialog = document.createElement('dialog');
  dialog.id = 'site-search-dialog';
  dialog.className = 'site-search-dialog';
  dialog.setAttribute('aria-labelledby', 'site-search-heading');
  dialog.innerHTML = '<div class="site-search-heading-row"><h2 id="site-search-heading">サイト内検索</h2>' +
    '<button type="button" class="site-search-close" aria-label="検索を閉じる">閉じる</button></div>' +
    '<form class="site-search-form" role="search"><label for="site-search-input">キーワード</label>' +
    '<p id="site-search-help">スペースで区切ると、すべてのキーワードを含むページを検索します。</p>' +
    '<div class="site-search-fields"><button type="submit" class="site-search-submit">検索</button></div></form>' +
    '<p id="site-search-status" class="site-search-status" role="status" aria-live="polite" aria-atomic="true"></p>';
  document.body.appendChild(dialog);
  var status = document.getElementById('site-search-status');
  var fields = dialog.querySelector('.site-search-fields');
  var sidebarTrigger = makeTrigger('キーワードで検索');
  sidebarTrigger.classList.add('site-search-sidebar-trigger');
  input.parentNode.insertBefore(sidebarTrigger, input);
  fields.insertBefore(input, fields.firstChild);
  dialog.appendChild(results);
  input.setAttribute('aria-describedby', 'site-search-help');
  input.setAttribute('aria-controls', 'site-search-results');
  input.placeholder = '例：レタッチ 無料';
  results.setAttribute('aria-label', '検索結果');
  var nav = header.querySelector('.site-nav') || header.querySelector('.mobile-header-inner, .wrap') || header;
  nav.appendChild(makeTrigger('検索'));
  header.classList.add('site-search-header');

  function makeTrigger(label) {
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'site-search-trigger';
    button.textContent = label;
    button.setAttribute('aria-label', 'サイト内検索を開く');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', 'site-search-dialog');
    button.addEventListener('click', function() {
      opener = button;
      dialog.showModal();
      input.focus();
      if (input.value.trim()) runSearch();
    });
    return button;
  }
  function loadIndex() {
    if (index) return Promise.resolve(index);
    if (loading) return loading;
    loading = fetch('/search-index.json')
      .then(function(response) {
        if (!response.ok) throw new Error('Search index unavailable');
        return response.json();
      })
      .then(function(data) {
        if (!Array.isArray(data)) throw new Error('Invalid search index');
        index = data.map(prepare);
        return index;
      })
      .catch(function(error) { loading = null; throw error; });
    return loading;
  }
  function clearResults() {
    results.hidden = true;
    results.innerHTML = '';
    status.textContent = '';
  }
  function scheduleSearch() {
    clearTimeout(timer);
    revision++;
    clearResults();
    if (!input.value.trim() || composing) return;
    timer = setTimeout(runSearch, 120);
  }
  function runSearch() {
    clearTimeout(timer);
    var query = input.value.trim(), current = ++revision;
    if (!query) { clearResults(); return; }
    status.textContent = '検索中…';
    loadIndex().then(function(entries) {
      if (current !== revision || !dialog.open) return;
      render(findHits(entries, query), query);
    }).catch(function() {
      if (current !== revision || !dialog.open) return;
      clearResults();
      status.textContent = '検索データを読み込めませんでした。もう一度「検索」を押してください。';
    });
  }
  function render(hits, query) {
    var terms = termsOf(query);
    status.textContent = hits.length ? hits.length + '件見つかりました。' + (hits.length > 12 ? '上位12件を表示します。' : '') : '「' + query + '」に該当するページはありません。';
    var html = '';
    hits.slice(0, 12).forEach(function(hit) {
      var record = hit.r, glossary = record.u.indexOf('glossary/') === 0;
      var guide = /^(index|archive|sitemap-links|about|contact|privacy-policy)\.html$/.test(record.u);
      html += '<a class="sr-item" href="/' + esc(record.u) + '"><span class="sr-tag sr-tag-' + (glossary ? 'glossary' : 'article') + '">' +
        (glossary ? '用語集' : guide ? '案内' : '記事') + '</span><span class="sr-title">' + highlight(record.t || '', terms) + '</span>';
      var snippet = record.d || record.b || '';
      if (snippet) html += '<span class="sr-snippet">' + excerpt(snippet, terms) + '</span>';
      html += '</a>';
    });
    results.innerHTML = html;
    results.hidden = !hits.length;
  }

  input.addEventListener('focus', function() { loadIndex().catch(function() {}); });
  input.addEventListener('compositionstart', function() { composing = true; revision++; clearTimeout(timer); });
  input.addEventListener('compositionend', function() { composing = false; scheduleSearch(); });
  input.addEventListener('input', function(event) { if (!event.isComposing) scheduleSearch(); });
  dialog.querySelector('form').addEventListener('submit', function(event) { event.preventDefault(); if (!composing) runSearch(); });
  dialog.querySelector('.site-search-close').addEventListener('click', function() { dialog.close(); });
  dialog.addEventListener('click', function(event) {
    if (event.target !== dialog) return;
    var rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  dialog.addEventListener('close', function() {
    clearTimeout(timer);
    revision++;
    if (opener && opener.isConnected) opener.focus();
  });
})();
