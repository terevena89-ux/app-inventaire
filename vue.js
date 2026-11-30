// =========================================================
// Vue de face d'un meuble (v0.9.1) : un tableau (facultatif) + des formes libres par-dessus.
// vue = { ratio (hauteur / largeur),
//         grille: { cols: [poids], rows: [poids], cells: [{ id, r, c, rs, cs, genre, nom, lien }] } | null,
//         formes: [{ id, t: rect | cercle | poly | ligne, x, y, w, h, rot, pts: [x1, y1, …], genre, nom, lien }] }
// Repère : 1000 de large, 1000 × ratio de haut. Rect / cercle : centre (x, y), taille w × h, rotation.
// Poly / ligne : pts en tableau plat (Firestore refuse les tableaux de tableaux).
// Une case ou une forme n'est reliée à un élément que si on le décide (lien), comme sur le plan.
// =========================================================

import { feuilleLiens } from "./relier.js";

const nid = () => Math.random().toString(36).slice(2, 9);
const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = n => `<svg class="ic"><use href="icones/icones.svg#${n}"></use></svg>`;
const copie = o => JSON.parse(JSON.stringify(o));
const num = (v, d = 0) => Number.isFinite(+v) ? Math.round(+v * 10) / 10 : d;
const borne = (v, a, b) => Math.min(b, Math.max(a, v));
const paires = f => { const o = []; for (let i = 0; i < f.length; i += 2) o.push([f[i], f[i + 1]]); return o; };
function bbox(p) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  p.forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const GENRES = { simple: "Case", etagere: "Étagère", tiroir: "Tiroir", penderie: "Penderie", porte: "Porte", dessus: "Dessus", dessous: "Dessous" };
const FORMES = { rect: "Rectangle", cercle: "Cercle", poly: "Polygone", ligne: "Ligne" };
const ICONE_FORME = { rect: "case", cercle: "objet", poly: "polygon", ligne: "minus" };

// Modèles de départ (dessin seulement : rien n'est créé dans la liste). Case = [ligne, colonne, hauteur, largeur, genre]
const MODELES = {
  etageres: { nom: "Étagères", ratio: 1.5, cols: [1], rows: [1, 1, 1, 1], cells: [[0, 0, 1, 1, "etagere"], [1, 0, 1, 1, "etagere"], [2, 0, 1, 1, "etagere"], [3, 0, 1, 1, "etagere"]] },
  tiroirs: { nom: "Tiroirs", ratio: 0.9, cols: [1], rows: [1, 1, 1], cells: [[0, 0, 1, 1, "tiroir"], [1, 0, 1, 1, "tiroir"], [2, 0, 1, 1, "tiroir"]] },
  commode: { nom: "Commode", ratio: 0.7, cols: [1, 1], rows: [1, 1, 1], cells: [0, 1, 2].flatMap(r => [[r, 0, 1, 1, "tiroir"], [r, 1, 1, 1, "tiroir"]]) },
  penderie: { nom: "Penderie + étagères", ratio: 1.4, cols: [2, 1], rows: [1, 1, 1], cells: [[0, 0, 3, 1, "penderie"], [0, 1, 1, 1, "etagere"], [1, 1, 1, 1, "etagere"], [2, 1, 1, 1, "etagere"]] },
  placard: { nom: "Placard 2 portes", ratio: 1.4, cols: [1, 1], rows: [1, 1, 1], cells: [0, 1, 2].flatMap(r => [[r, 0, 1, 1, "etagere"], [r, 1, 1, 1, "etagere"]]) },
  lit: { nom: "Lit", ratio: 0.5, cols: [1], rows: [2, 1], cells: [[0, 0, 1, 1, "dessus"], [1, 0, 1, 1, "dessous"]] },
  bureau: { nom: "Bureau", ratio: 0.6, cols: [2, 1], rows: [1, 1, 1], cells: [[0, 0, 1, 2, "dessus"], [1, 0, 2, 1, "dessous"], [1, 1, 1, 1, "tiroir"], [2, 1, 1, 1, "tiroir"]] },
  case: { nom: "Une case", ratio: 1, cols: [1], rows: [1], cells: [[0, 0, 1, 1, "simple"]] }
};
const grilleModele = m => completer({ cols: [...m.cols], rows: [...m.rows],
  cells: m.cells.map(([r, c, rs, cs, genre]) => ({ id: nid(), r, c, rs, cs, genre, nom: "", lien: "" })) });

// ---------- Données ----------
function completer(g) {   // chaque emplacement du tableau couvert par une seule case ; les trous deviennent des cases simples
  const R = g.rows.length, C = g.cols.length, pris = Array.from({ length: R }, () => Array(C).fill(false));
  const garde = [];
  for (const k of g.cells) {
    k.r = borne(Math.round(k.r), 0, R - 1); k.c = borne(Math.round(k.c), 0, C - 1);
    k.rs = borne(Math.round(k.rs) || 1, 1, R - k.r); k.cs = borne(Math.round(k.cs) || 1, 1, C - k.c);
    let libre = true;
    for (let r = k.r; r < k.r + k.rs && libre; r++) for (let c = k.c; c < k.c + k.cs; c++) if (pris[r][c]) { libre = false; break; }
    if (!libre) continue;
    for (let r = k.r; r < k.r + k.rs; r++) for (let c = k.c; c < k.c + k.cs; c++) pris[r][c] = true;
    garde.push(k);
  }
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) if (!pris[r][c]) garde.push({ id: nid(), r, c, rs: 1, cs: 1, genre: "simple", nom: "", lien: "" });
  g.cells = garde.sort((a, b) => a.r - b.r || a.c - b.c);
  return g;
}
export function normaliserVue(v) {
  if (!v || typeof v !== "object" || Array.isArray(v.cols)) return null;   // ancien format en colonnes : abandonné
  const tab = x => Array.isArray(x) ? x.filter(y => y && typeof y === "object") : [];
  const poids = x => borne(num(x, 1) || 1, 0.05, 5000);
  const texte = (x, n) => String(x || "").slice(0, n);
  const genre = x => GENRES[x] ? x : "simple";
  let grille = null;
  const g = v.grille;
  if (g && Array.isArray(g.cols) && Array.isArray(g.rows) && g.cols.length && g.rows.length && g.cols.length <= 40 && g.rows.length <= 60) {
    grille = completer({ cols: g.cols.map(poids), rows: g.rows.map(poids),
      cells: tab(g.cells).map(k => ({ id: texte(k.id, 20) || nid(), r: +k.r || 0, c: +k.c || 0, rs: +k.rs || 1, cs: +k.cs || 1,
        genre: genre(k.genre), nom: texte(k.nom, 60), lien: texte(k.lien, 40) })) });
  }
  const formes = tab(v.formes).filter(f => FORMES[f.t]).map(f => ({ id: texte(f.id, 20) || nid(), t: f.t,
    x: num(f.x), y: num(f.y), w: Math.max(10, num(f.w, 200)), h: Math.max(10, num(f.h, 200)), rot: num(f.rot),
    pts: (Array.isArray(f.pts) ? f.pts : []).map(x => num(x)), genre: genre(f.genre), nom: texte(f.nom, 60), lien: texte(f.lien, 40) }))
    .filter(f => f.t === "poly" ? f.pts.length >= 6 && f.pts.length % 2 === 0 : f.t === "ligne" ? f.pts.length === 4 : true).slice(0, 200);
  if (!grille && !formes.length) return null;
  return { ratio: borne(num(v.ratio, 1) || 1, 0.2, 4), grille, formes };
}
// Tout ce qui est dessiné (cases + formes), pour chercher un lien
export const morceaux = v => v ? [...(v.grille?.cells || []), ...v.formes] : [];
export const liensVue = v => morceaux(v).map(x => x.lien).filter(Boolean);
export function sansLien(v, id) {   // copie de la vue sans ce lien
  const c = copie(v);
  morceaux(c).forEach(x => { if (x.lien === id) x.lien = ""; });
  return c;
}

// Positions des lignes du tableau (en unités) : xs[0] = 0 … xs[C] = 1000
function lignes(g, Hu) {
  const cum = (l, tot) => { const s = l.reduce((a, b) => a + b, 0), o = [0]; l.forEach(x => o.push(o[o.length - 1] + x / s * tot)); return o; };
  return { xs: cum(g.cols, 1000), ys: cum(g.rows, Hu) };
}

// ---------- Affichage (consultation) ----------
// o = { W, maxH, focus, objet, nom(id), contenu(id) -> [{ id, nom, photo, cont, couleur }], mini }
export function vueHTML(vue, o = {}) {
  const Hu = 1000 * vue.ratio;
  let w = o.W || 340, h = w * vue.ratio;
  if (o.maxH && h > o.maxH) { h = o.maxH; w = h / vue.ratio; }
  const pc = (v, tot) => (v / tot * 100).toFixed(3) + "%";
  const puce = x => `<span class="vf-puce${x.cont ? " contenant" : ""}${x.id === o.objet ? " actif" : ""}${x.couleur ? " coul-" + x.couleur : ""}" data-ouvre="${x.id}">${x.photo ? `<img src="${x.photo}" alt="">` : ""}<span>${esc(x.nom)}</span></span>`;
  const etiquette = x => {
    if (o.mini) return "";
    const n = x.nom || (x.lien && o.nom ? o.nom(x.lien) : ""), kids = x.lien && o.contenu ? o.contenu(x.lien) : [];
    return (n ? `<span class="vf-nom">${esc(n)}</span>` : "") + (kids.length ? `<div class="vf-contenu">${kids.map(puce).join("")}</div>` : "");
  };
  const attr = x => x.lien ? ` data-lien="${esc(x.lien)}"` : "";
  const cls = x => `g-${x.genre}${x.lien ? " lie" : ""}${x.lien && x.lien === o.focus ? " actif" : ""}`;
  let s = `<div class="vf${o.mini ? " mini" : ""}" style="width:${Math.round(w)}px;height:${Math.round(h)}px">`;
  const g = vue.grille;
  if (g) s += `<div class="vf-grille" style="grid-template-columns:${g.cols.map(x => x + "fr").join(" ")};grid-template-rows:${g.rows.map(x => x + "fr").join(" ")}">`
    + g.cells.map(k => `<div class="vf-case ${cls(k)}" style="grid-area:${k.r + 1}/${k.c + 1}/span ${k.rs}/span ${k.cs}"${attr(k)}>${etiquette(k)}</div>`).join("") + `</div>`;
  const traits = vue.formes.filter(f => f.t === "poly" || f.t === "ligne");
  if (traits.length) s += `<svg class="vf-svg" viewBox="0 0 1000 ${Hu}" preserveAspectRatio="none">${traits.map(f => f.t === "ligne"
    ? `<line class="vf-trait ${cls(f)}" x1="${f.pts[0]}" y1="${f.pts[1]}" x2="${f.pts[2]}" y2="${f.pts[3]}"/>`
    : `<polygon class="vf-poly ${cls(f)}" points="${paires(f.pts).map(p => p.join(",")).join(" ")}"/>`).join("")}</svg>`;
  for (const f of vue.formes) {
    if (f.t === "rect" || f.t === "cercle") {
      s += `<div class="vf-forme t-${f.t} ${cls(f)}" style="left:${pc(f.x - f.w / 2, 1000)};top:${pc(f.y - f.h / 2, Hu)};width:${pc(f.w, 1000)};height:${pc(f.h, Hu)}${f.rot ? `;transform:rotate(${f.rot}deg)` : ""}"${attr(f)}>${etiquette(f)}</div>`;
    } else {
      // Polygone : étiquette sur sa boîte ; ligne (étagère) : bande juste au-dessus
      const b = bbox(paires(f.pts)), haut = Hu * 0.16;
      const z = f.t === "ligne" ? { x: b.x, y: Math.max(0, b.y - haut), w: Math.max(b.w, 120), h: Math.min(b.y, haut) + b.h } : b;
      if (f.lien || f.nom) s += `<div class="vf-etiq${f.t === "ligne" ? " sur-ligne" : ""}${f.lien && f.lien === o.focus ? " actif" : ""}" style="left:${pc(z.x, 1000)};top:${pc(z.y, Hu)};width:${pc(z.w, 1000)};height:${pc(z.h, Hu)}"${attr(f)}>${etiquette(f)}</div>`;
    }
  }
  return s + `</div>`;
}
// Les étiquettes qui ne tiennent pas dans leur case sont cachées et remplacées par « +N » (avant : elles débordaient)
export function ajusterEtiquettes(racine) {
  racine.querySelectorAll(".vf-contenu").forEach(z => {
    if (z.scrollHeight <= z.clientHeight + 1 && z.scrollWidth <= z.clientWidth + 1) return;
    const puces = [...z.querySelectorAll(".vf-puce")], plus = document.createElement("span");
    plus.className = "vf-puce vf-plus";
    z.appendChild(plus);
    let caches = 0;
    for (let i = puces.length - 1; i >= 0 && (z.scrollHeight > z.clientHeight + 1); i--) { puces[i].hidden = true; caches++; plus.textContent = "+" + caches; }
    if (!caches) plus.remove();
    else if (z.scrollHeight > z.clientHeight + 1) plus.hidden = true;   // case minuscule : rien ne tient
  });
}
export function apercuModele(cle) {
  const m = MODELES[cle];
  return vueHTML({ ratio: m.ratio, grille: grilleModele(m), formes: [] }, { W: 60, maxH: 64, mini: true });
}

// ---------- Éditeur plein écran ----------
// Tableau : petites poignées au-dessus (colonnes) et à gauche (lignes) pour régler les largeurs ;
// toucher une case la choisit, tirer un de ses 4 bords l'étend sur les voisines (fusion) ou la réduit.
// Formes : glisser pour déplacer, poignée au coin pour étirer, poignée ronde pour tourner, coins du polygone.
// Tout s'aimante : bords du meuble, lignes du tableau, bords et coins des autres formes.
// o = { titre, nom(id), enregistrer(vue|null), fermer(), vibrer(type), relier: { candidats(), delier(id), creer(nom) } }
let ed = null;
export const editeurVueOuvert = () => !!ed;
const M = 90;   // marge autour du meuble (poignées)
const Hu = () => Math.round(1000 * ed.vue.ratio);

export function ouvrirEditeurVue(depart, o) {
  fermerEditeurVue();
  const racine = document.createElement("div");
  racine.className = "pe ve";
  racine.innerHTML = `<div class="pe-tete">
      <button class="btn-icone" data-ve="fini" aria-label="Terminé">${ic("arrow-left")}</button>
      <h2>${esc(o.titre)}</h2>
      <button class="btn-icone" data-ve="annuler" aria-label="Annuler">${ic("undo")}</button>
    </div>
    <svg class="pe-svg ve-svg" preserveAspectRatio="xMidYMid meet"></svg>
    <div class="pe-bas"></div>`;
  document.body.appendChild(racine);
  const vue = normaliserVue(depart) || { ratio: 1, grille: null, formes: [] };
  ed = { o, racine, svg: racine.querySelector(".ve-svg"), bas: racine.querySelector(".pe-bas"), vue, sel: null, histo: [], op: null, minuteur: null, change: false };
  brancher();
  dessiner();
  if (!vue.grille && !vue.formes.length) modeles(); else panneau();
}
export function fermerEditeurVue() {
  if (!ed) return;
  sauver();
  ed.obs.disconnect();
  ed.racine.remove();
  ed = null;
}
function sauver() {
  clearTimeout(ed.minuteur); ed.minuteur = null;
  if (!ed.change) return;
  ed.change = false;
  ed.o.enregistrer(normaliserVue(copie(ed.vue)));
}
function changement() { ed.change = true; clearTimeout(ed.minuteur); ed.minuteur = setTimeout(sauver, 700); }
function memoriser() { ed.histo.push(JSON.stringify(ed.vue)); if (ed.histo.length > 50) ed.histo.shift(); }

const kpx = () => { const m = ed.svg.getScreenCTM(); return m && m.a ? 1 / m.a : 2; };   // unités par pixel écran
function versVue(cx, cy) {
  const p = ed.svg.createSVGPoint(); p.x = cx; p.y = cy;
  const q = p.matrixTransform(ed.svg.getScreenCTM().inverse());
  return { x: q.x, y: q.y };
}
function choisi() {
  const s = ed.sel;
  if (!s) return null;
  return s.k === "case" ? ed.vue.grille?.cells.find(k => k.id === s.id) || null : ed.vue.formes.find(f => f.id === s.id) || null;
}

// Décor d'une case selon son genre (traits fins, comme un croquis de meuble)
function decor(genre, x, y, w, h, k) {
  const t = Math.min(w, h);
  if (genre === "tiroir") return `<line class="ve-deco" x1="${x + w / 2 - Math.min(40, w / 5)}" y1="${y + h - 14 * k}" x2="${x + w / 2 + Math.min(40, w / 5)}" y2="${y + h - 14 * k}"/>`;
  if (genre === "penderie") return `<line class="ve-deco" x1="${x + 10}" y1="${y + Math.min(40, h / 5)}" x2="${x + w - 10}" y2="${y + Math.min(40, h / 5)}"/>`;
  if (genre === "porte") return `<circle class="ve-deco plein" cx="${x + w - Math.min(24, t / 5)}" cy="${y + h / 2}" r="${Math.max(3, 4 * k)}"/>`;
  if (genre === "etagere") return `<line class="ve-deco epais" x1="${x}" y1="${y + h}" x2="${x + w}" y2="${y + h}"/>`;
  return "";
}

function dessiner() {
  const v = ed.vue, H = Hu(), k = kpx(), g = v.grille;
  ed.svg.setAttribute("viewBox", `${-M} ${-M} ${1000 + 2 * M} ${H + 2 * M}`);
  const fs = 13 * k, nomDe = x => x.nom || (x.lien ? ed.o.nom(x.lien) : "");
  let s = `<rect class="ve-cadre" x="0" y="0" width="1000" height="${H}"/>`;
  if (g) {
    const { xs, ys } = lignes(g, H);
    for (const c of g.cells) {
      const x = xs[c.c], y = ys[c.r], w = xs[c.c + c.cs] - x, h = ys[c.r + c.rs] - y, sel = ed.sel?.id === c.id;
      s += `<rect class="ve-case g-${c.genre}${c.lien ? " lie" : ""}${sel ? " sel" : ""}${c.genre === "dessous" ? " pointille" : ""}" x="${x}" y="${y}" width="${w}" height="${h}" data-k="case" data-id="${c.id}"/>`
        + decor(c.genre, x, y, w, h, k);
      const n = nomDe(c);
      if (n) s += `<text class="ve-nom" x="${x + 6 * k}" y="${y + 16 * k}" font-size="${fs}">${esc(n)}</text>`;
    }
    // Poignées des séparateurs : au-dessus (colonnes), à gauche (lignes)
    xs.slice(1, -1).forEach((x, i) => { s += `<line class="ve-guide" x1="${x}" y1="${-M * .45}" x2="${x}" y2="0"/><circle class="ve-sep" cx="${x}" cy="${-M * .45}" r="${11 * k}" data-k="sep" data-dir="c" data-i="${i + 1}"/>`; });
    ys.slice(1, -1).forEach((y, i) => { s += `<line class="ve-guide" x1="${-M * .45}" y1="${y}" x2="0" y2="${y}"/><circle class="ve-sep" cx="${-M * .45}" cy="${y}" r="${11 * k}" data-k="sep" data-dir="r" data-i="${i + 1}"/>`; });
  }
  for (const f of v.formes) {
    const sel = ed.sel?.id === f.id, cls = `ve-forme g-${f.genre}${f.lien ? " lie" : ""}${sel ? " sel" : ""}`, d = `data-k="forme" data-id="${f.id}"`;
    if (f.t === "rect") s += `<g transform="translate(${f.x} ${f.y}) rotate(${f.rot})"><rect class="${cls}" x="${-f.w / 2}" y="${-f.h / 2}" width="${f.w}" height="${f.h}" ${d}/>${decor(f.genre, -f.w / 2, -f.h / 2, f.w, f.h, k)}</g>`;
    else if (f.t === "cercle") s += `<ellipse class="${cls}" cx="${f.x}" cy="${f.y}" rx="${f.w / 2}" ry="${f.h / 2}" transform="rotate(${f.rot} ${f.x} ${f.y})" ${d}/>`;
    else if (f.t === "poly") s += `<polygon class="${cls}" points="${paires(f.pts).map(p => p.join(",")).join(" ")}" ${d}/>`;
    else s += `<line class="ve-trait${sel ? " sel" : ""}${f.lien ? " lie" : ""}" x1="${f.pts[0]}" y1="${f.pts[1]}" x2="${f.pts[2]}" y2="${f.pts[3]}"/>
      <line class="ve-prise" x1="${f.pts[0]}" y1="${f.pts[1]}" x2="${f.pts[2]}" y2="${f.pts[3]}" stroke-width="${26 * k}" ${d}/>`;
    const n = nomDe(f);
    if (n) { const b = f.pts.length ? bbox(paires(f.pts)) : { x: f.x - f.w / 2, y: f.y - f.h / 2 }; s += `<text class="ve-nom" x="${b.x + 6 * k}" y="${b.y + (f.t === "ligne" ? -6 * k : 16 * k)}" font-size="${fs}">${esc(n)}</text>`; }
  }
  // Poignées de ce qui est choisi
  const obj = choisi(), r = 11 * k;
  if (obj && ed.sel.k === "case") {
    const { xs, ys } = lignes(g, H), x0 = xs[obj.c], x1 = xs[obj.c + obj.cs], y0 = ys[obj.r], y1 = ys[obj.r + obj.rs];
    [["g", x0, (y0 + y1) / 2], ["d", x1, (y0 + y1) / 2], ["h", (x0 + x1) / 2, y0], ["b", (x0 + x1) / 2, y1]].forEach(([c, x, y]) => {
      const vert = c === "g" || c === "d";
      s += `<rect class="ve-bord" x="${x - (vert ? 7 : 22) * k}" y="${y - (vert ? 22 : 7) * k}" width="${(vert ? 14 : 44) * k}" height="${(vert ? 44 : 14) * k}" rx="${6 * k}" data-k="bord" data-cote="${c}"/>`;
    });
  } else if (obj && (obj.t === "rect" || obj.t === "cercle")) {
    const rr = obj.rot * Math.PI / 180, tr = (lx, ly) => [obj.x + lx * Math.cos(rr) - ly * Math.sin(rr), obj.y + lx * Math.sin(rr) + ly * Math.cos(rr)];
    const [tx, ty] = tr(obj.w / 2, obj.h / 2), [hx, hy] = tr(0, -obj.h / 2), [qx, qy] = tr(0, -obj.h / 2 - 40 * k);
    s += `<line class="pe-cadre" x1="${hx}" y1="${hy}" x2="${qx}" y2="${qy}"/><circle class="pe-poignee" cx="${tx}" cy="${ty}" r="${r}" data-k="taille"/><circle class="pe-poignee rot" cx="${qx}" cy="${qy}" r="${r}" data-k="rot"/>`;
  } else if (obj) {
    const p = paires(obj.pts);
    if (obj.t === "poly") p.forEach(([x, y], i) => { const [x2, y2] = p[(i + 1) % p.length]; s += `<circle class="pe-plus" cx="${(x + x2) / 2}" cy="${(y + y2) / 2}" r="${r * .6}" data-k="milieu" data-i="${i}"/>`; });
    p.forEach(([x, y], i) => { s += `<circle class="pe-poignee${ed.sel.pt === i ? " choisi" : ""}" cx="${x}" cy="${y}" r="${r}" data-k="pt" data-i="${i}"/>`; });
  }
  // Hauteur du meuble : poignée sous le cadre
  s += `<rect class="ve-tire" x="${500 - 40 * k}" y="${H + M * .3}" width="${80 * k}" height="${12 * k}" rx="${6 * k}" data-k="cadre"/>`;
  ed.svg.innerHTML = s;
}

// ---------- Aimants ----------
function cibles(sauf) {   // lignes verticales (xs) et horizontales (ys) où s'accrocher
  const H = Hu(), X = [0, 500, 1000], Y = [0, H / 2, H];
  if (ed.vue.grille) { const l = lignes(ed.vue.grille, H); X.push(...l.xs); Y.push(...l.ys); }
  for (const f of ed.vue.formes) {
    if (f.id === sauf) continue;
    if (f.pts.length) paires(f.pts).forEach(([x, y]) => { X.push(x); Y.push(y); });
    else { const b = boiteForme(f); X.push(b.x, b.x + b.w, f.x); Y.push(b.y, b.y + b.h, f.y); }
  }
  return { X, Y };
}
function boiteForme(f) {
  if (f.pts.length) return bbox(paires(f.pts));
  const r = f.rot * Math.PI / 180, c = Math.abs(Math.cos(r)), s = Math.abs(Math.sin(r));
  const w = f.w * c + f.h * s, h = f.w * s + f.h * c;
  return { x: f.x - w / 2, y: f.y - h / 2, w, h };
}
// Meilleure correction pour amener une des valeurs « vals » sur une cible (dans la tolérance)
function corr(vals, cibl, tol) {
  let m = null;
  for (const v of vals) for (const c of cibl) { const d = c - v; if (Math.abs(d) < tol && (m == null || Math.abs(d) < Math.abs(m))) m = d; }
  return m;
}
function tic(op, cle) { if (cle && cle !== op.aimante) ed.o.vibrer?.("tic"); op.aimante = cle; }

// ---------- Tableau : opérations ----------
function insererCol(g, p) {   // nouvelle colonne à la position p
  g.cols.splice(p, 0, g.cols[Math.max(0, p - 1)] || 1);
  g.cells.forEach(k => { if (k.c >= p) k.c++; else if (k.c + k.cs > p) k.cs++; });
  completer(g);
}
function insererLigne(g, p) {
  g.rows.splice(p, 0, g.rows[Math.max(0, p - 1)] || 1);
  g.cells.forEach(k => { if (k.r >= p) k.r++; else if (k.r + k.rs > p) k.rs++; });
  completer(g);
}
function retirerCol(g, i) {
  g.cols.splice(i, 1);
  g.cells = g.cells.filter(k => !(k.c === i && k.cs === 1));
  g.cells.forEach(k => { if (k.c > i) k.c--; else if (k.c + k.cs > i) k.cs--; });
  completer(g);
}
function retirerLigne(g, i) {
  g.rows.splice(i, 1);
  g.cells = g.cells.filter(k => !(k.r === i && k.rs === 1));
  g.cells.forEach(k => { if (k.r > i) k.r--; else if (k.r + k.rs > i) k.rs--; });
  completer(g);
}
// Étend / réduit une case vers le rectangle (r, c, rs, cs). Refusé si une autre case n'y serait qu'à moitié.
function etendre(g, cell, r, c, rs, cs) {
  if (rs < 1 || cs < 1) return false;
  const dedans = k => k.r >= r && k.c >= c && k.r + k.rs <= r + rs && k.c + k.cs <= c + cs;
  const touche = k => k.r < r + rs && k.r + k.rs > r && k.c < c + cs && k.c + k.cs > c;
  if (g.cells.some(k => k !== cell && touche(k) && !dedans(k))) return false;
  g.cells = g.cells.filter(k => k === cell || !dedans(k));
  Object.assign(cell, { r, c, rs, cs });
  completer(g);
  return true;
}

// ---------- Gestes ----------
function brancher() {
  const { svg } = ed;
  ed.obs = new ResizeObserver(() => { if (ed) dessiner(); });
  ed.obs.observe(svg);
  svg.addEventListener("pointerdown", e => {
    if (!e.isPrimary || ed.op) return;
    try { svg.setPointerCapture(e.pointerId); } catch (x) { /* doigt levé */ }
    const cible = e.target.closest("[data-k]"), P = versVue(e.clientX, e.clientY);
    ed.op = { x0: e.clientX, y0: e.clientY, P0: P, cible, k: cible?.dataset.k, avant: copie(ed.vue), memo: JSON.stringify(ed.vue), bouge: false, sel0: ed.sel && { ...ed.sel } };
  });
  svg.addEventListener("pointermove", e => {
    const op = ed.op;
    if (!op || !e.isPrimary) return;
    if (!op.bouge && Math.hypot(e.clientX - op.x0, e.clientY - op.y0) < 5) return;
    op.bouge = true;
    const P = versVue(e.clientX, e.clientY), dx = P.x - op.P0.x, dy = P.y - op.P0.y, tol = 12 * kpx();
    const v = ed.vue = copie(op.avant), H = Hu(), g = v.grille;
    if (op.k === "sep") {
      const dir = op.cible.dataset.dir, i = +op.cible.dataset.i, l = lignes(g, H), pos = dir === "c" ? l.xs : l.ys, poids = dir === "c" ? g.cols : g.rows;
      const tot = dir === "c" ? 1000 : H, n = borne((dir === "c" ? P.x : P.y), pos[i - 1] + 20, pos[i + 1] - 20);
      const tailles = pos.slice(1).map((p, j) => p - pos[j]);
      tailles[i - 1] = n - pos[i - 1]; tailles[i] = pos[i + 1] - n;
      poids.splice(0, poids.length, ...tailles.map(t => Math.round(t / tot * 1000) / 10));
    } else if (op.k === "bord") {
      const cell = g.cells.find(k => k.id === ed.sel?.id), l = lignes(g, H), c = op.cible.dataset.cote;
      if (cell) {
        const proche = (pos, val) => pos.reduce((m, p, j) => Math.abs(p - val) < Math.abs(pos[m] - val) ? j : m, 0);
        let { r, c: cc, rs, cs } = cell;
        if (c === "d") cs = Math.max(cc + 1, proche(l.xs, P.x)) - cc;
        if (c === "g") { const j = Math.min(cc + cs - 1, proche(l.xs, P.x)); cs = cc + cs - j; cc = j; }
        if (c === "b") rs = Math.max(r + 1, proche(l.ys, P.y)) - r;
        if (c === "h") { const j = Math.min(r + rs - 1, proche(l.ys, P.y)); rs = r + rs - j; r = j; }
        const cle = `${r},${cc},${rs},${cs}`;
        if (!etendre(g, cell, r, cc, rs, cs)) ed.vue = copie(op.avant); else tic(op, cle);
      }
    } else if (op.k === "cadre") {
      v.ratio = borne(Math.round((P.y - M * .3) / 10) / 100, 0.2, 4);
    } else if (op.k === "forme") {
      const f = v.formes.find(x => x.id === op.cible.dataset.id);
      ed.sel = { k: "forme", id: f.id };
      const b0 = boiteForme(f), { X, Y } = cibles(f.id);
      let mx = corr([b0.x + dx, b0.x + b0.w / 2 + dx, b0.x + b0.w + dx], X, tol), my = corr([b0.y + dy, b0.y + b0.h / 2 + dy, b0.y + b0.h + dy], Y, tol);
      const ddx = dx + (mx || 0), ddy = dy + (my || 0);
      tic(op, mx != null || my != null ? `${mx}|${my}` : "");
      if (f.pts.length) f.pts = f.pts.map((x, i) => Math.round(x + (i % 2 ? ddy : ddx)));
      else { f.x = Math.round(f.x + ddx); f.y = Math.round(f.y + ddy); }
    } else if (op.k === "pt") {
      const f = v.formes.find(x => x.id === ed.sel.id), i = +op.cible.dataset.i, { X, Y } = cibles(f.id);
      const autres = paires(f.pts).filter((_, j) => j !== i);
      autres.forEach(([x, y]) => { X.push(x); Y.push(y); });
      const ax = corr([P.x], X, tol), ay = corr([P.y], Y, tol);
      f.pts[2 * i] = Math.round(P.x + (ax || 0)); f.pts[2 * i + 1] = Math.round(P.y + (ay || 0));
      ed.sel.pt = i;
      tic(op, ax != null || ay != null ? `${ax}|${ay}` : "");
    } else if (op.k === "taille") {
      const f = v.formes.find(x => x.id === ed.sel.id), { X, Y } = cibles(f.id);
      let Px = P.x, Py = P.y;
      if (!f.rot) { const ax = corr([Px], X, tol), ay = corr([Py], Y, tol); Px += ax || 0; Py += ay || 0; tic(op, ax != null || ay != null ? `${ax}|${ay}` : ""); }
      const r = -f.rot * Math.PI / 180, lx = (Px - f.x) * Math.cos(r) - (Py - f.y) * Math.sin(r), ly = (Px - f.x) * Math.sin(r) + (Py - f.y) * Math.cos(r);
      f.w = Math.max(20, Math.round(2 * Math.abs(lx))); f.h = Math.max(20, Math.round(2 * Math.abs(ly)));
    } else if (op.k === "rot") {
      const f = v.formes.find(x => x.id === ed.sel.id);
      f.rot = (Math.round((Math.atan2(P.y - f.y, P.x - f.x) * 180 / Math.PI + 90) / 15) * 15 + 360) % 360;
    }
    dessiner();
  });
  const fin = e => {
    const op = ed.op;
    if (!op || !e.isPrimary) return;
    ed.op = null;
    if (!op.bouge) {   // simple toucher
      const k = op.k, id = op.cible?.dataset.id;
      if (k === "case" || k === "forme") ed.sel = { k, id };
      else if (k === "pt") ed.sel.pt = +op.cible.dataset.i;
      else if (k === "milieu") {
        memoriser();
        const f = choisi(), i = +op.cible.dataset.i, n = f.pts.length / 2, j = (i + 1) % n;
        f.pts.splice(2 * (i + 1), 0, Math.round((f.pts[2 * i] + f.pts[2 * j]) / 2), Math.round((f.pts[2 * i + 1] + f.pts[2 * j + 1]) / 2));
        ed.sel.pt = i + 1;
        changement();
      } else if (!["bord", "sep", "taille", "rot", "cadre"].includes(k)) ed.sel = null;
    } else if (JSON.stringify(ed.vue) !== op.memo) { ed.histo.push(op.memo); changement(); }
    dessiner();
    if (!op.bouge || !ed.bas.querySelector(".rl")) panneau();
  };
  svg.addEventListener("pointerup", fin);
  svg.addEventListener("pointercancel", fin);
  ed.racine.addEventListener("click", e => { const b = e.target.closest("[data-ve]"); if (b) action(b.dataset.ve, b); });
  ed.racine.addEventListener("input", e => {
    if (!e.target.matches("[data-ve-nom]")) return;
    const obj = choisi();
    if (!obj) return;
    if (!ed.nomMemo) { memoriser(); ed.nomMemo = true; }
    obj.nom = e.target.value; dessiner(); changement();
  });
}

function action(a, b) {
  const v = ed.vue, obj = choisi(), g = v.grille;
  if (a === "fini") { ed.o.fermer(); return; }
  if (a === "annuler") { if (!ed.histo.length) return; ed.vue = JSON.parse(ed.histo.pop()); ed.sel = null; changement(); dessiner(); panneau(); return; }
  if (a === "fermer-feuille") { panneau(); return; }
  if (a === "modeles") { modeles(); return; }
  if (a === "relier" && obj) { relier(obj); return; }
  memoriser();
  if (a === "modele") {
    const cle = b.dataset.mod;
    if (cle === "aucun") v.grille = null;
    else {
      // Les liens et noms des cases déjà là sont repris dans l'ordre (rien de perdu en changeant de modèle)
      const anciennes = (g?.cells || []).filter(k => k.lien || k.nom), m = MODELES[cle];
      v.grille = grilleModele(m);
      v.grille.cells.forEach((k, i) => { if (anciennes[i]) { k.lien = anciennes[i].lien; k.nom = anciennes[i].nom; } });
      if (!g && !v.formes.length) v.ratio = m.ratio;
    }
    ed.sel = null;
  } else if (a === "col" || a === "ligne") {
    if (!g) v.grille = completer({ cols: [1], rows: [1], cells: [] });
    else if (a === "col") insererCol(g, obj && ed.sel.k === "case" ? obj.c + obj.cs : g.cols.length);
    else insererLigne(g, obj && ed.sel.k === "case" ? obj.r + obj.rs : g.rows.length);
  } else if (a === "moins-col" && obj && g.cols.length > 1) { retirerCol(g, obj.c); ed.sel = null; }
  else if (a === "moins-ligne" && obj && g.rows.length > 1) { retirerLigne(g, obj.r); ed.sel = null; }
  else if (a === "defusion" && obj) { obj.rs = 1; obj.cs = 1; completer(g); }
  else if (a === "genre" && obj) obj.genre = b.dataset.genre;
  else if (FORMES[a]) {
    const H = Hu(), f = { id: nid(), t: a, x: 500, y: Math.round(H / 2), w: a === "cercle" ? 220 : 300, h: a === "cercle" ? 220 : 200, rot: 0, pts: [], genre: "simple", nom: "", lien: "" };
    if (a === "poly") f.pts = [350, H / 2 - 120, 650, H / 2 - 120, 700, H / 2 + 120, 300, H / 2 + 120].map(Math.round);
    if (a === "ligne") f.pts = [250, Math.round(H / 2), 750, Math.round(H / 2)];
    v.formes.push(f); ed.sel = { k: "forme", id: f.id };
  } else if (a === "tourner" && obj) obj.rot = (obj.rot + 90) % 360;
  else if (a === "retirer-pt" && obj && ed.sel.pt != null && obj.pts.length > 6) { obj.pts.splice(2 * ed.sel.pt, 2); ed.sel.pt = null; }
  else if (a === "dupliquer" && obj && ed.sel.k === "forme") {
    const c = copie(obj); c.id = nid(); c.lien = "";
    if (c.pts.length) c.pts = c.pts.map(x => x + 30); else { c.x += 30; c.y += 30; }
    v.formes.push(c); ed.sel = { k: "forme", id: c.id };
  } else if (a === "supprimer" && obj && ed.sel.k === "forme") { v.formes = v.formes.filter(f => f !== obj); ed.sel = null; }
  else { ed.histo.pop(); return; }
  changement(); dessiner(); panneau();
}

// Barre du bas : outils d'ajout, ou réglages de ce qui est choisi
function panneau() {
  ed.nomMemo = false;
  const obj = choisi(), g = ed.vue.grille;
  if (!obj) {
    ed.sel = null;
    ed.bas.innerHTML = `<div class="pe-ligne">${Object.entries(FORMES).map(([t, n]) => `<button class="btn" data-ve="${t}">${ic(ICONE_FORME[t])}${n === "Rectangle" ? "Rect." : n === "Polygone" ? "Poly." : n}</button>`).join("")}</div>
      <div class="pe-ligne"><button class="btn" data-ve="modeles">${ic("case")}Tableau</button>
        <button class="btn" data-ve="col">${ic("plus")}Colonne</button><button class="btn" data-ve="ligne">${ic("plus")}Ligne</button></div>`;
    return;
  }
  const case_ = ed.sel.k === "case", nomLien = obj.lien ? ed.o.nom(obj.lien) : "";
  let h = `<div class="pe-ligne"><input class="pe-nom" data-ve-nom placeholder="${case_ ? "Nom de la case" : FORMES[obj.t]}" value="${esc(obj.nom)}" maxlength="60">
      <button class="btn pe-relier" data-ve="relier">${ic("link")}<span>${nomLien ? esc(nomLien) : "Relier"}</span></button></div>`;
  if (case_ || obj.t === "rect" || obj.t === "cercle") h += `<div class="ve-genres">${Object.entries(GENRES).map(([k, n]) => `<button data-ve="genre" data-genre="${k}" aria-pressed="${obj.genre === k}">${n}</button>`).join("")}</div>`;
  const outils = [];
  if (case_) {
    outils.push(`<button class="btn" data-ve="col">${ic("plus")}Col.</button>`, `<button class="btn" data-ve="ligne">${ic("plus")}Ligne</button>`);
    if (g.cols.length > 1) outils.push(`<button class="btn" data-ve="moins-col" aria-label="Retirer la colonne">${ic("minus")}Col.</button>`);
    if (g.rows.length > 1) outils.push(`<button class="btn" data-ve="moins-ligne" aria-label="Retirer la ligne">${ic("minus")}Ligne</button>`);
    if (obj.rs > 1 || obj.cs > 1) outils.push(`<button class="btn" data-ve="defusion">Défusionner</button>`);
  } else {
    if (obj.t === "rect" || obj.t === "cercle") outils.push(`<button class="btn" data-ve="tourner">${ic("rotate")}90°</button>`);
    if (obj.t === "poly" && ed.sel.pt != null && obj.pts.length > 6) outils.push(`<button class="btn" data-ve="retirer-pt">${ic("x")}Point</button>`);
    outils.push(`<button class="btn" data-ve="dupliquer" aria-label="Dupliquer">${ic("copy")}</button>`, `<button class="btn danger" data-ve="supprimer" aria-label="Supprimer">${ic("trash")}</button>`);
  }
  ed.bas.innerHTML = h + `<div class="pe-ligne ve-outils">${outils.join("")}</div>`;
}
function modeles() {
  ed.bas.innerHTML = `<div class="pe-feuille-tete"><span class="h4">Tableau</span><button class="btn-icone petit" data-ve="fermer-feuille" aria-label="Fermer">${ic("x")}</button></div>
    <div class="pe-feuille"><div class="ve-modeles">${Object.entries(MODELES).map(([k, m]) => `<button data-ve="modele" data-mod="${k}">${apercuModele(k)}<span>${esc(m.nom)}</span></button>`).join("")}
      <button data-ve="modele" data-mod="aucun"><span class="ve-aucun">${ic("x")}</span><span>Sans tableau</span></button></div></div>`;
}

// Relier : les liens déjà posés ailleurs dans CE meuble sont réglés ici, ceux d'ailleurs par l'appli (o.relier.delier)
function relier(obj) {
  const locaux = new Map();
  morceaux(ed.vue).forEach(x => { if (x !== obj && x.lien) locaux.set(x.lien, "ici, " + (x.nom || "une autre case")); });
  const poser = id => {
    memoriser();
    if (id) {
      morceaux(ed.vue).forEach(x => { if (x !== obj && x.lien === id) x.lien = ""; });
      ed.o.relier.delier(id);
    }
    obj.lien = id;
    changement(); dessiner(); panneau();
  };
  feuilleLiens(ed.bas, {
    candidats: ed.o.relier.candidats().map(c => locaux.has(c.id) ? { ...c, ailleurs: locaux.get(c.id) } : c),
    actuel: obj.lien, nomCreer: obj.nom, creerQuoi: "Case",
    choisir: poser,
    creer: nom => { const id = ed.o.relier.creer(nom); if (id) poser(id); },
    fermer: () => panneau()
  });
}
