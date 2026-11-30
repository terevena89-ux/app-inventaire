// =========================================================
// Feuille « Relier à… », commune au plan et à la vue de face (v0.9.1).
// Par défaut seulement le bon genre (pièces et meubles sur le plan, cases sur la vue de face) ;
// « Tout » = tout l'inventaire. Pas encore reliés d'abord ; déjà reliés barrés (avec où) :
// les toucher les relie ici quand même (l'ancien lien saute). « Créer ici » crée l'élément et le relie.
// =========================================================

const esc = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const ic = n => `<svg class="ic"><use href="icones/icones.svg#${n}"></use></svg>`;
const sans = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

// o = { candidats: [{ id, nom, ic, chemin, texte, defaut, ailleurs }], actuel, nomCreer, creerQuoi,
//       choisir(id), creer(nom), fermer() }
export function feuilleLiens(bas, o) {
  let q = "", tout = false;
  const div = document.createElement("div");
  div.className = "rl";
  div.innerHTML = `<div class="pe-feuille-tete"><span class="h4">Relier à…</span>
      <button class="btn-icone petit" data-rl="fermer" aria-label="Fermer">${ic("x")}</button></div>
    <div class="pe-ligne"><input class="rl-champ" data-rl-nom placeholder="${esc(o.creerQuoi)} : nom" value="${esc(o.nomCreer)}" maxlength="60">
      <button class="btn" data-rl="creer">${ic("plus")}Créer ici</button></div>
    <div class="pe-ligne"><div class="recherche">${ic("search")}<input data-rl-q type="search" placeholder="Chercher"></div>
      <button class="btn rl-tout" data-rl="tout" aria-pressed="false">Tout</button></div>
    <div class="pe-feuille rl-liste"></div>`;
  bas.innerHTML = "";
  bas.appendChild(div);
  const liste = div.querySelector(".rl-liste");
  const remplir = () => {
    const mots = sans(q).split(/\s+/).filter(Boolean);
    const l = o.candidats.filter(c => (tout || c.defaut || c.id === o.actuel) && mots.every(m => c.texte.includes(m)));
    const ligne = c => `<button class="d-ligne${c.id === o.actuel ? " ici" : ""}${c.ailleurs && c.id !== o.actuel ? " barre" : ""}" data-rl="lien" data-id="${c.id}">
      ${ic(c.ic)}<span class="d-txt"><span class="d-nom">${esc(c.nom)}</span><span class="d-ch">${esc(c.id === o.actuel ? "Relié ici" : c.ailleurs ? "Relié : " + c.ailleurs : c.chemin)}</span></span></button>`;
    const libres = l.filter(c => !c.ailleurs || c.id === o.actuel), pris = l.filter(c => c.ailleurs && c.id !== o.actuel);
    liste.innerHTML = (o.actuel ? `<button class="d-ligne" data-rl="lien" data-id="">${ic("unlink")}<span class="d-txt"><span class="d-nom">Ne plus relier</span></span></button>` : "")
      + ([...libres.slice(0, 150), ...pris.slice(0, 150)].map(ligne).join("") || `<p class="vide">${tout ? "Rien trouvé" : "Rien — « Tout » pour voir le reste"}</p>`);
  };
  div.addEventListener("click", e => {
    const b = e.target.closest("[data-rl]");
    if (!b) return;
    const a = b.dataset.rl;
    if (a === "fermer") o.fermer();
    else if (a === "tout") { tout = !tout; b.setAttribute("aria-pressed", tout); remplir(); }
    else if (a === "lien") o.choisir(b.dataset.id);
    else if (a === "creer") {
      const champ = div.querySelector("[data-rl-nom]"), nom = champ.value.trim();
      if (!nom) { champ.focus(); return; }
      o.creer(nom);
    }
  });
  div.addEventListener("input", e => { if (e.target.matches("[data-rl-q]")) { q = e.target.value; remplir(); } });
  div.addEventListener("keydown", e => { if (e.key === "Enter" && e.target.matches("[data-rl-nom]")) { e.preventDefault(); div.querySelector('[data-rl="creer"]').click(); } });
  remplir();
}
