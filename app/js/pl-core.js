/*
 * Noyau partagé : parsing du programme du coach + formats.
 * Script classique (pas de import/export) : chargé par l'appli (<script>),
 * par les tests Node (vm) et copié tel quel dans Apps Script (Parser.gs).
 */
var PL = (function () {
  'use strict';

  var norm = function (s) {
    return String(s == null ? '' : s).normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();
  };

  /* ---------- CSV ---------- */
  function parseCsv(text) {
    var rows = [], row = [], field = '', q = false, i = 0, c;
    text = String(text).replace(/^﻿/, '');
    while (i < text.length) {
      c = text[i];
      if (q) {
        if (c === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
        } else field += c;
      } else if (c === '"') q = true;
      else if (c === ',') { row.push(field); field = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
      i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
  }

  /* ---------- Fusions ---------- */
  function fillMerges(grid, merges) {
    var g = grid.map(function (r) { return r.map(function (v) { return v == null ? '' : String(v); }); });
    (merges || []).forEach(function (m) {
      var v = (g[m.r] && g[m.r][m.c]) || '';
      for (var r = m.r; r < m.r + m.h; r++) {
        if (!g[r]) continue;
        for (var c = m.c; c < m.c + m.w; c++) g[r][c] = v;
      }
    });
    return g;
  }

  /* ---------- Nombres ---------- */
  function num(s) {
    var t = String(s == null ? '' : s).trim().replace(',', '.');
    if (!/^-?\d+(\.\d+)?$/.test(t)) return null;
    return parseFloat(t);
  }
  function fmt(n) {
    if (n == null || isNaN(n)) return '';
    var r = Math.round(n * 100) / 100;
    return String(r).replace('.', ',');
  }

  /* ---------- Parsing du programme ---------- */
  var SESSION_RE = /^s[eé]ance\s*(\d+)/i;

  function cell(g, r, c) { return (g[r] && g[r][c] != null) ? String(g[r][c]) : ''; }

  function findHeader(g) {
    for (var r = 0; r < g.length; r++) {
      for (var c = 0; c < (g[r] || []).length; c++) {
        if (norm(g[r][c]) === 'rpe prevu') return r;
      }
    }
    return -1;
  }

  function weekNumberAt(g, hr, c) {
    for (var r = hr - 1; r >= 0; r--) {
      for (var cc = c; cc >= 0; cc--) {
        var m = /semaine\s*(\d+)/i.exec(cell(g, r, cc));
        if (m) return parseInt(m[1], 10);
        if (cc < c && norm(cell(g, hr, cc)) === 'rpe prevu') break; // ne pas remonter dans la semaine précédente
      }
    }
    return null;
  }

  function parseWellness(g, re) {
    for (var r = 0; r < g.length; r++) {
      for (var c = 0; c < (g[r] || []).length; c++) {
        if (!re.test(cell(g, r, c))) continue;
        var jcols = {};
        for (var cc = c + 1; cc < g[r].length; cc++) {
          var m = /^j\s*(\d+)$/i.exec(cell(g, r, cc).trim());
          if (m) jcols[parseInt(m[1], 10)] = cc;
          else if (Object.keys(jcols).length && cell(g, r, cc).trim()) break;
        }
        var weeks = {};
        for (var rr = r + 1; rr < g.length; rr++) {
          var sm = /^s\s*(\d+)$/i.exec(cell(g, rr, c).trim());
          if (!sm) break;
          var w = parseInt(sm[1], 10), byS = {};
          Object.keys(jcols).forEach(function (j) {
            byS[j] = { row: rr, col: jcols[j], value: cell(g, rr, jcols[j]).trim() };
          });
          weeks[w] = byS;
        }
        if (Object.keys(jcols).length && Object.keys(weeks).length) return { weeks: weeks };
      }
    }
    return null;
  }

  function parseProgram(grid, merges) {
    var g = fillMerges(grid || [], merges || []);
    var hr = findHeader(g);
    var result = { weeks: [], sessions: [], wellness: { pain: null, form: null } };
    result.wellness.pain = parseWellness(g, /douleur/i);
    result.wellness.form = parseWellness(g, /forme/i);
    if (hr < 0) return result;

    var H = g[hr], colName = -1, colSets = -1, colReps = -1, weekCols = [];
    for (var c = 0; c < H.length; c++) {
      var h = norm(H[c]);
      if (h === 'mouvements' || h === 'mouvement' || h === 'exercice' || h === 'exercices') colName = c;
      else if (h === 'series' || h === 'serie') colSets = c;
      else if (h === 'reps' || h === 'rep' || h === 'repetitions') colReps = c;
      else if (h === 'rpe prevu') {
        var wk = { week: weekNumberAt(g, hr, c) || (weekCols.length + 1), rpePlanned: c, load: -1, rpeActual: -1, remark: -1 };
        for (var k = c + 1; k < Math.min(c + 4, H.length); k++) {
          var hk = norm(H[k]);
          if (hk === 'charge') wk.load = k;
          else if (hk === 'rpe reel') wk.rpeActual = k;
          else if (hk.indexOf('remarque') === 0) wk.remark = k;
        }
        weekCols.push(wk);
      }
    }
    result.weeks = weekCols.map(function (w) { return w.week; });

    var session = null, lastName = '', exercise = null;
    for (var r = hr; r < g.length; r++) {
      var a = cell(g, r, 0).trim();
      var sm = SESSION_RE.exec(a);
      if (sm) {
        var n = parseInt(sm[1], 10);
        if (!session || session.num !== n) {
          session = { num: n, exercises: [] };
          result.sessions.push(session);
          lastName = ''; exercise = null;
        }
      } else if (a && r > hr) {
        break; // autre zone (SBD, tableaux…) : fin du programme
      }
      if (r === hr || !session) continue;
      var setsRaw = cell(g, r, colSets).trim(), repsRaw = cell(g, r, colReps).trim();
      var rawName = cell(g, r, colName).trim();
      var hasPlan = weekCols.some(function (w) { return cell(g, r, w.rpePlanned).trim(); });
      // Une ligne de séries : un nombre de séries, ou au moins des reps / un RPE prévu sous un nom.
      var isLine = num(setsRaw) != null || (rawName || lastName) && (repsRaw || hasPlan) && (setsRaw || repsRaw);
      if (!isLine) {
        if (rawName) lastName = rawName; else { lastName = ''; exercise = null; }
        continue;
      }
      var sets = num(setsRaw) != null ? num(setsRaw) : 1;
      var reps = num(repsRaw) != null ? num(repsRaw) : repsRaw;
      var name = rawName || lastName;
      if (!exercise || name !== exercise.name) {
        var occ = session.exercises.filter(function (e) { return e.name === name; }).length;
        exercise = { name: name, occ: occ, lines: [] };
        session.exercises.push(exercise);
      }
      lastName = name;
      var line = { idx: exercise.lines.length, row: r, sets: sets, reps: reps, weeks: {} };
      weekCols.forEach(function (w) {
        line.weeks[w.week] = {
          rpePlanned: cell(g, r, w.rpePlanned).trim(),
          load: w.load >= 0 ? cell(g, r, w.load).trim() : '',
          rpeActual: w.rpeActual >= 0 ? cell(g, r, w.rpeActual).trim() : '',
          remark: w.remark >= 0 ? cell(g, r, w.remark).trim() : '',
          cells: {
            rpeActual: w.rpeActual >= 0 ? { row: r, col: w.rpeActual } : null,
            remark: w.remark >= 0 ? { row: r, col: w.remark } : null
          }
        };
      });
      exercise.lines.push(line);
    }
    return result;
  }

  /* ---------- Formats ---------- */
  function encodeRpes(arr) {
    return (arr || []).filter(function (x) { return x != null; }).map(fmt).join(' / ');
  }
  function decodeRpes(s) {
    return String(s || '').split('/').map(function (x) { return num(x); }).filter(function (x) { return x != null; });
  }

  // « 83 kg », « 83 / ? / 80 kg — texte » ; « 5 kg de moins… » reste du texte.
  var LOAD_TOKEN = '(?:\\d+(?:[.,]\\d+)?|\\?)';
  var REMARK_RE = new RegExp('^\\s*(' + LOAD_TOKEN + '(?:\\s*\\/\\s*' + LOAD_TOKEN + ')*)\\s*kg\\s*(?:[—–]\\s*([\\s\\S]*))?$', 'i');
  function encodeRemark(o) {
    var loads = (o && o.loads || []).slice();
    while (loads.length && loads[loads.length - 1] == null) loads.pop();
    var text = String(o && o.text || '').trim();
    var prefix = '';
    if (loads.some(function (x) { return x != null; })) {
      var same = loads.every(function (x) { return x === loads[0]; });
      var f = function (x) { return x == null ? '?' : fmt(x); };
      prefix = (same ? f(loads[0]) : loads.map(f).join(' / ')) + ' kg';
    }
    if (prefix && text) return prefix + ' — ' + text;
    return prefix || text;
  }
  function decodeRemark(s) {
    var m = REMARK_RE.exec(String(s || ''));
    if (!m) return { loads: [], text: String(s || '').trim() };
    var loads = m[1].split('/').map(function (x) { return x.trim() === '?' ? null : num(x); });
    return { loads: loads, text: (m[2] || '').trim() };
  }

  function backoffPct(s) {
    var m = /back[\s-]*off\s*(\d+(?:[.,]\d+)?)\s*%/i.exec(String(s || ''));
    return m ? num(m[1]) : null;
  }
  function backoffLoad(top, pct) {
    return Math.round(top * (1 - pct / 100) / 2.5) * 2.5;
  }

  /* ---------- Ciblage par libellés ---------- */
  function findCell(program, t) {
    if (t.field === 'pain' || t.field === 'form') {
      var wl = program.wellness[t.field];
      var x = wl && wl.weeks[t.week] && wl.weeks[t.week][t.session];
      return x ? { row: x.row, col: x.col } : null;
    }
    if (t.field !== 'rpeActual' && t.field !== 'remark') return null;
    var s = program.sessions.filter(function (z) { return z.num === t.session; })[0];
    if (!s) return null;
    var e = s.exercises.filter(function (z) { return z.name === t.exercise && z.occ === (t.occ || 0); })[0];
    var l = e && e.lines[t.line];
    var w = l && l.weeks[t.week];
    var cc = w && w.cells[t.field];
    return cc ? { row: cc.row, col: cc.col } : null;
  }

  return {
    parseCsv: parseCsv, fillMerges: fillMerges, parseProgram: parseProgram,
    num: num, fmt: fmt, encodeRpes: encodeRpes, decodeRpes: decodeRpes,
    encodeRemark: encodeRemark, decodeRemark: decodeRemark,
    backoffPct: backoffPct, backoffLoad: backoffLoad, findCell: findCell
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = PL;
