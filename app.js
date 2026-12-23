// =========================================================
// Inventaire — où sont rangés mes objets.
//   1. Base et données   2. Stockage   3. Arbre (qui est dans quoi)
//   4. Navigation        5. Affichage  6. Actions   7. Glisser
//   8. Excel             9. Démarrage
// =========================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import {
  getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect,
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager,
  doc, collection, onSnapshot, setDoc, writeBatch, serverTimestamp
} from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { ajouterFeuille, telechargerClasseur, lireClasseur, chargerExcelJS } from "./excel-style.js";
import { normaliserPlan, planVide, vueHTML as planHTML, ouvrirEditeur, fermerEditeur, editeurOuvert, cadrage, svgVue, boiteTournee, centrePlan } from "./plan.js";
import { normaliserVue, vueHTML, ajusterEtiquettes, ouvrirEditeurVue, fermerEditeurVue, editeurVueOuvert, morceaux, liensVue, sansLien } from "./vue.js";

// ---------- 1. Base et données ----------

const VERSION = "v0.12.3";
const NOM_APPLI = "app-inventaire";

// Tout est un « élément » (lieu, pièce, meuble, boîte, objet) rangé dans un autre (parent).
// Le type ne sert qu'à l'icône et au type proposé à l'ajout : n'importe quoi peut contenir n'importe quoi.
// Élément = { id, nom, type, parent, note, tags[], photo, historique[{ de, le }], cree }
//   historique : anciens emplacements (chemin en texte, car l'ancien contenant a pu être supprimé)
const TYPES = {
  lieu:   { nom: "Lieu",   ic: "home" },
  piece:  { nom: "Pièce",  ic: "door" },
  meuble: { nom: "Meuble", ic: "meuble" },
  case:   { nom: "Case",   ic: "case" },    // compartiment d'un meuble (étagère, tiroir…) : vue de face
  boite:  { nom: "Boîte",  ic: "box" },
  objet:  { nom: "Objet",  ic: "objet" }
};
const ORDRE_TYPES = Object.keys(TYPES);
const TYPE_PROPOSE = { "": "lieu", lieu: "piece", piece: "meuble", meuble: "objet", case: "objet", boite: "objet", objet: "objet" };
const MAX_HISTO = 20;

let elements = new Map();     // id -> élément
let donnees = { idees: "", statuts: [], tagsCouleurs: {} };  // document général : Notes, statuts, couleurs des tags (normaliserDonnees)

const CLE_REGLAGES = "inv-reglages";
let reglages = { theme: "auto", animations: "completes", vibrations: true };
try { Object.assign(reglages, JSON.parse(localStorage.getItem(CLE_REGLAGES)) || {}); } catch (e) { /* défauts */ }
function changerReglage(nom, valeur) {
  reglages[nom] = valeur;
  try { localStorage.setItem(CLE_REGLAGES, JSON.stringify(reglages)); } catch (e) { /* stockage bloqué */ }
}

const $ = id => document.getElementById(id);
const PLANCHE = "icones/icones.svg#";
const icone = nom => `<svg class="ic"><use href="${PLANCHE}${nom}"></use></svg>`;
const nouvelId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-3);
const simplifier = t => String(t || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();
const echapper = t => String(t ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dateCourte = ms => ms ? new Date(ms).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric" }) : "";
const triNom = (a, b) => a.nom.localeCompare(b.nom, "fr", { numeric: true, sensitivity: "base" });

function normaliser(id, d) {
  return {
    id,
    nom: String(d.nom || "").trim() || "Sans nom",
    type: TYPES[d.type] ? d.type : "objet",
    parent: String(d.parent || ""),
    note: String(d.note || ""),
    sertA: String(d.sertA || "").trim().slice(0, 120),   // v0.9 : à quoi sert un contenant (« affaires de rando »)
    tags: Array.isArray(d.tags) ? [...new Set(d.tags.map(t => String(t).trim()).filter(Boolean))] : [],
    photo: typeof d.photo === "string" && d.photo.startsWith("data:image/") ? d.photo : "",
    historique: Array.isArray(d.historique)
      ? d.historique.filter(h => h && typeof h.de === "string").map(h => ({ de: h.de, le: Number(h.le) || 0 })).slice(-MAX_HISTO) : [],
    cree: Number(d.cree) || 0,
    plan: normaliserPlan(d.plan),        // seulement pour un lieu (plan.js)
    vue: normaliserVue(d.vue),           // vue de face (vue.js) ; l'ancienne « facade » en colonnes est abandonnée (v0.9.1)
    couleur: COULEURS.includes(d.couleur) ? d.couleur : "",   // tuile de l'icône (au choix)
    ic: ICONES_CHOIX[d.ic] ? d.ic : "",   // icône au choix (sinon celle du type)
    ordre: d.ordre == null || !Number.isFinite(+d.ordre) ? null : +d.ordre,   // ordre choisi à la main (glisser), sinon tri automatique
    principal: !!d.principal,           // lieu montré en grand sur l'accueil (étoile)
    etat: typeof d.etat === "string" && d.etat !== "mobile" ? d.etat : "",   // id d'un statut (donnees.statuts) ; inconnu = ignoré à l'affichage
    mobile: !!d.mobile,                  // objet qui bouge souvent (pas d'endroit fixe)
    quantite: d.quantite === "" || d.quantite == null || !Number.isFinite(+d.quantite) ? null : Math.max(0, Math.round(+d.quantite)),
    achat: normaliserAchat(d.achat),
    // Sorti de l'inventaire (jeté, donné…) : gardé pour l'écran Archive. avec = id de l'élément sorti avec lui (son contenant)
    archive: d.archive && d.archive.le ? { raison: RAISONS[d.archive.raison] ? d.archive.raison : "autre", le: Number(d.archive.le) || 0,
      de: String(d.archive.de || ""), avec: String(d.archive.avec || "") } : null
  };
}
// Statuts et couleurs des tags (v0.10, synchronisés dans le document général).
// aranger / introuvable / mobile : utilisés par l'appli (Ranger, Vérifier…) → renommables mais pas supprimables.
// Mobile n'est pas un statut exclusif : il s'ajoute (champ `mobile` de l'élément).
const PALETTE = { jaune: "#D9A520", ambre: "#E08A1E", orange: "#E8743B", peche: "#E39A7B", corail: "#E0654F", rouge: "#D64541",
  framboise: "#C2456E", rose: "#D96AA0", mauve: "#B06FC4", violet: "#8A6FD6", lavande: "#9A8FE0", indigo: "#5B6FD0",
  bleu: "#4A8FD9", ciel: "#3FA7D6", turquoise: "#2BAAA0", menthe: "#3DB389", vert: "#5AA846", olive: "#8C9A35",
  sapin: "#3E8A62", kaki: "#9A8A55", brun: "#A0704A", taupe: "#8E7F74", ardoise: "#6F7F96", gris: "#8F8F8F" };
const STATUTS_FIXES = ["aranger", "introuvable", "mobile"];
const STATUTS_DEFAUT = [{ id: "aranger", nom: "À ranger", couleur: "ambre" }, { id: "introuvable", nom: "Introuvable", couleur: "rouge" },
  { id: "mobile", nom: "Mobile", couleur: "bleu" }];
function normaliserDonnees(d = {}) {
  const vus = new Set(), statuts = [];
  (Array.isArray(d.statuts) ? d.statuts : []).forEach(s => {
    const id = String(s?.id || "");
    if (!id || vus.has(id)) return;
    vus.add(id);
    statuts.push({ id, nom: String(s.nom || "").trim().slice(0, 30) || "Statut", couleur: PALETTE[s.couleur] ? s.couleur : "gris" });
  });
  STATUTS_DEFAUT.forEach(s => { if (!vus.has(s.id)) statuts.push({ ...s }); });
  const tagsCouleurs = {};
  Object.entries(d.tagsCouleurs && typeof d.tagsCouleurs === "object" ? d.tagsCouleurs : {}).forEach(([t, c]) => { if (PALETTE[c]) tagsCouleurs[t] = c; });
  // Icônes mises de côté (Réglages › Icônes) : groupes entiers ou une par une ; seulement des noms connus
  const ic = d.iconesCachees && typeof d.iconesCachees === "object" ? d.iconesCachees : {};
  const iconesCachees = { groupes: (Array.isArray(ic.groupes) ? ic.groupes : []).filter(g => typeof g === "string"),
    icones: (Array.isArray(ic.icones) ? ic.icones : []).filter(k => typeof k === "string") };
  return { idees: String(d.idees || ""), statuts, tagsCouleurs, iconesCachees };
}
const statutDe = id => id ? donnees.statuts.find(s => s.id === id) || null : null;
const statutsExclusifs = () => donnees.statuts.filter(s => s.id !== "mobile");
const couleurHex = c => PALETTE[c] || "";
const couleurTag = t => couleurHex(donnees.tagsCouleurs[t]) || "var(--accent)";
donnees = normaliserDonnees(donnees);
const COULEURS = ["blanc", "beige", "jaune", "orange", "corail", "rouge", "rose", "violet", "bleu", "marine", "turquoise", "vert", "sapin", "marron", "gris", "noir"];
// Icônes au choix (Tabler « i-… » dans icones.svg), par thème. Les clés sont gardées dans les éléments : n'en renommer aucune.
const ICONES_GROUPES = [
  ["Contenants", { "box": "Boîte", "package": "Carton", "archive": "Caisse", "shopping-bag": "Sac", "paper-bag": "Sachet", "backpack": "Sac à dos", "briefcase": "Pochette", "luggage": "Valise", "basket": "Panier", "bucket": "Bac", "salt": "Bocal", "flask": "Flacon", "inbox": "Tiroir" }],
  ["Meubles et pièces", { "armchair": "Fauteuil", "armchair-2": "Chaise", "sofa": "Canapé", "bed": "Lit", "bed-flat": "Matelas", "desk": "Bureau", "table": "Table", "door": "Porte", "window": "Fenêtre", "stairs": "Escalier", "home": "Maison", "building": "Immeuble", "building-warehouse": "Garage", "fridge": "Frigo", "microwave": "Micro-ondes", "toilet-paper": "Toilettes", "lamp-2": "Lampe de bureau", "air-conditioning": "Clim", "fence": "Clôture", "mailbox": "Boîte aux lettres", "layout-grid": "Étagère", "columns": "Placard" }],
  ["Vêtements et accessoires", { "shirt": "T-shirt", "shirt-sport": "Maillot", "jacket": "Veste", "sock": "Chaussette", "shoe": "Chaussure", "hanger": "Cintre", "tie": "Cravate", "sunglasses": "Lunettes de soleil", "device-watch": "Montre", "diamond": "Bijou", "umbrella": "Parapluie", "hanger-2": "Penderie", "shirt-off": "Linge", "eyeglass-2": "Lunettes 2" }],
  ["Cuisine et nourriture", { "cup": "Tasse", "tools-kitchen-2": "Couverts", "soup": "Cuisine", "bowl": "Bol", "bottle": "Bouteille", "chef-hat": "Toque", "tools-kitchen": "Ustensiles", "tools-kitchen-3": "Couverts 2", "grill": "Barbecue", "mug": "Mug", "coffee": "Café", "teapot": "Théière", "glass": "Verre", "glass-full": "Verre plein", "glass-cocktail": "Cocktail", "beer": "Bière", "milk": "Lait", "bread": "Pain", "baguette": "Baguette", "cheese": "Fromage", "egg": "Œuf", "meat": "Viande", "fish": "Poisson", "apple": "Pomme", "carrot": "Carotte", "lemon": "Citron", "pepper": "Piment", "pizza": "Pizza", "cake": "Gâteau", "cookie": "Biscuit", "candy": "Bonbon", "ice-cream": "Glace", "bowl-chopsticks": "Riz", "baby-bottle": "Biberon" }],
  ["Maison et ménage", { "wash-machine": "Linge", "ironing-1": "Fer à repasser", "lamp": "Lampe", "candle": "Bougie", "bath": "Bain", "spray": "Spray", "bucket-droplet": "Seau", "wash": "Lessive", "wash-dry": "Séchage", "vacuum-cleaner": "Aspirateur", "trash": "Poubelle", "recycle": "Recyclage", "droplet": "Eau", "flame": "Flamme", "bulb": "Ampoule", "alarm": "Réveil", "clock": "Horloge", "bell": "Sonnette", "lock": "Cadenas", "frame": "Cadre", "photo": "Photos", "flower": "Fleur", "plant-2": "Plante 2", "cactus": "Cactus", "feather": "Plume" }],
  ["Bricolage et jardin", { "hammer": "Marteau", "tool": "Clé", "tools": "Outils", "ruler": "Règle", "ruler-measure": "Mètre", "ladder": "Échelle", "paint": "Peinture", "brush": "Pinceau", "shovel": "Pelle", "axe": "Hache", "plant": "Plante", "tree": "Arbre", "leaf": "Feuille", "magnet": "Aimant", "paperclip": "Trombone", "scissors": "Ciseaux", "needle-thread": "Couture", "wall": "Mur" }],
  ["Électronique", { "plug": "Chargeur", "battery": "Pile", "plug-connected": "Prise", "battery-charging": "Batterie", "usb": "Câble USB", "device-mobile": "Téléphone", "device-tablet": "Tablette", "device-laptop": "Ordinateur", "device-desktop": "PC fixe", "device-tv": "Télé", "device-speaker": "Enceinte", "device-gamepad-2": "Jeu vidéo", "device-remote": "Télécommande", "device-sd-card": "Carte SD", "device-floppy": "Disquette", "disc": "Disque", "headphones": "Casque", "microphone": "Micro", "camera": "Photo", "video": "Caméra", "printer": "Imprimante", "keyboard": "Clavier", "mouse": "Souris", "router": "Box internet", "radio": "Radio", "antenna": "Antenne" }],
  ["Papiers et bureau", { "key": "Clés", "file-text": "Papiers", "folder": "Dossier", "folders": "Classeur", "file-invoice": "Facture", "receipt": "Ticket de caisse", "file-certificate": "Diplôme", "certificate": "Certificat", "id": "Carte d'identité", "license": "Permis", "mail": "Courrier", "notebook": "Cahier", "notes": "Notes", "clipboard": "Bloc-notes", "calendar": "Agenda", "address-book": "Carnet d'adresses", "book": "Livre", "books": "Livres", "pencil": "Crayon", "ballpen": "Stylo", "eraser": "Gomme", "wallet": "Portefeuille", "credit-card": "Carte bancaire", "cash": "Billets", "coin": "Pièces", "pig-money": "Tirelire" }],
  ["Sport, plein air et voyage", { "bike": "Vélo", "run": "Course", "walk": "Marche", "trekking": "Rando", "mountain": "Montagne", "tent": "Camping", "campfire": "Feu de camp", "swimming": "Natation", "ski-jumping": "Ski", "skateboard": "Skate", "barbell": "Musculation", "yoga": "Yoga", "stretching": "Étirements", "ball-football": "Ballon", "ball-basketball": "Basket", "ball-tennis": "Tennis", "ball-volleyball": "Volley", "ball-bowling": "Bowling", "golf": "Golf", "fish-hook": "Pêche", "sailboat": "Bateau", "beach": "Plage", "snowflake": "Neige", "sun": "Soleil", "compass": "Boussole", "map": "Carte", "plane": "Voyage", "car": "Voiture", "train": "Train", "scooter": "Trottinette", "helmet": "Casque vélo", "trophy": "Trophée", "medal": "Médaille" }],
  ["Loisirs et fêtes", { "music": "Musique", "guitar-pick": "Guitare", "piano": "Piano", "vinyl": "Vinyle", "palette": "Peinture", "puzzle": "Jeu", "chess": "Échecs", "cards": "Cartes", "dice": "Dés", "movie": "Film", "ticket": "Billet", "gift": "Cadeau", "balloon": "Ballon de fête", "confetti": "Confettis", "christmas-tree": "Sapin", "star": "Étoile", "heart": "Cœur" }],
  ["Santé et soins", { "pill": "Médicament", "first-aid-kit": "Pharmacie", "eyeglass": "Lunettes", "medicine-syrup": "Sirop", "vaccine": "Seringue", "bandage": "Pansement", "stethoscope": "Stéthoscope", "temperature": "Thermomètre", "dental": "Dents", "wheelchair": "Fauteuil roulant", "massage": "Massage", "heartbeat": "Santé", "droplet-half": "Crème", "mood-smile": "Visage" }],
  ["Enfants et animaux", { "baby-carriage": "Poussette", "horse-toy": "Jouet", "lego": "Lego", "mood-kid": "Enfant", "school": "École", "paw": "Animal", "dog": "Chien", "cat": "Chat", "fish-bone": "Arêtes", "bone": "Os", "butterfly": "Papillon", "horse": "Cheval" }]
];
const ICONES_CHOIX = Object.assign({}, ...ICONES_GROUPES.map(([, g]) => g));
const icDe = e => e.ic ? "i-" + e.ic : TYPES[e.type].ic;
const couleurDe = id => { const c = elements.get(id)?.couleur; return c ? " coul-" + c : ""; };   // classe CSS (plan)
const RAISONS = { jete: "Jeté", donne: "Donné", vendu: "Vendu", perdu: "Perdu", autre: "Autre" };
// Achat = { date, garantie (AAAA-MM-JJ), prix (€), facture (photo) } ; null si rien n'est rempli
function normaliserAchat(a) {
  if (!a || typeof a !== "object") return null;
  const jour = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) ? String(v) : "";
  const r = { date: jour(a.date), garantie: jour(a.garantie),
    prix: a.prix === "" || a.prix == null || !Number.isFinite(+a.prix) ? null : Math.round(+a.prix * 100) / 100,
    facture: typeof a.facture === "string" && a.facture.startsWith("data:image/") ? a.facture : "" };
  return r.date || r.garantie || r.prix != null || r.facture ? r : null;
}

// ---------- 2. Stockage ----------
//   users/{uid}/app-inventaire/donnees                 -> { idees }
//   users/{uid}/app-inventaire/donnees/elements/{id}   -> un élément (une photo pèse jusqu'à ~60 Ko)
// Hors ligne : Firestore garde les écritures et les envoie au retour du réseau. Conflit : la dernière gagne.
// Mode démo (adresse …?demo) : tout dans ce navigateur, sans compte (pour tester).
const MODE_DEMO = new URLSearchParams(location.search).has("demo");

let db = null, auth = null, uid = null;
const refDonnees = () => doc(db, "users", uid, NOM_APPLI, "donnees");
const refElement = id => doc(db, "users", uid, NOM_APPLI, "donnees", "elements", id);

function erreurEcriture(err) { console.error(err); afficherToast("Échec de l'enregistrement", null); }
const pourEnvoi = e => { const { id, ...reste } = e; return { ...reste, maj: serverTimestamp() }; };

function ecrire(liste) {
  liste.forEach(e => elements.set(e.id, e));
  rafraichir();
  if (MODE_DEMO) { sauverDemo(); return; }
  for (let i = 0; i < liste.length; i += 400) {   // un paquet Firestore = 500 opérations max
    const lot = writeBatch(db);
    liste.slice(i, i + 400).forEach(e => lot.set(refElement(e.id), pourEnvoi(e)));
    lot.commit().catch(erreurEcriture);
  }
}
function effacer(ids) {
  ids.forEach(id => elements.delete(id));
  rafraichir();
  if (MODE_DEMO) { sauverDemo(); return; }
  for (let i = 0; i < ids.length; i += 400) {
    const lot = writeBatch(db);
    ids.slice(i, i + 400).forEach(id => lot.delete(refElement(id)));
    lot.commit().catch(erreurEcriture);
  }
}
let videHorsLigne = false;  // 1er lancement sans réseau : données pas encore reçues
// Document « donnees » reçu ? À part des éléments : Clean to go met lieux et pièces dans le même cache, l'appli peut
// donc s'ouvrir avec eux et des réglages par défaut (les enregistrer effaçait statuts, couleurs de tags et notes)
let donneesRecues = false;
function peutEcrire() {
  if (MODE_DEMO || donneesRecues) return true;
  afficherToast(navigator.onLine ? "Chargement : réessaie dans un instant" : "Hors ligne : attends le réseau pour modifier", null);
  return false;
}
function sauverDonnees() {
  if (MODE_DEMO) { sauverDemo(); return; }
  if (!peutEcrire()) return;
  setDoc(refDonnees(), { ...donnees, maj: serverTimestamp() }).catch(erreurEcriture);
}
function sauverDemo() {
  try { localStorage.setItem("inv-demo", JSON.stringify({ donnees, elements: [...elements.values()] })); }
  catch (e) { afficherToast("Mémoire du navigateur pleine", null); }
}
function demarrerDemo() {
  try {
    const d = JSON.parse(localStorage.getItem("inv-demo")) || {};
    donnees = normaliserDonnees(d.donnees || {});
    elements = new Map((d.elements || []).map(e => [e.id, normaliser(e.id, e)]));
  } catch (e) { /* on part de zéro */ }
  texteCompte = "Mode démo : sur cet appareil seulement";
  majSynchro();
  indexer();
  router();
}

let metaDonnees = null, metaElements = null, nettoye = false;
function demarrerFirebase() {
  const app = initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = initializeFirestore(app, {
    ignoreUndefinedProperties: true,
    localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() })
  });
  onAuthStateChanged(auth, user => {
    if (!user) { montrer("connexion"); return; }
    uid = user.uid;
    texteCompte = `Connecté : ${user.displayName || user.email}`;
    onSnapshot(refDonnees(), { includeMetadataChanges: true }, snap => {
      metaDonnees = snap.metadata; majSynchro();
      if (snap.exists() || !snap.metadata.fromCache) donneesRecues = true;
      if (snap.exists()) {
        donnees = normaliserDonnees(snap.data());
        NotesIdees.maj(donnees.idees);
        if (charge) rafraichir();   // statuts / couleurs changés sur l'autre appareil
      }
    });
    let charge = false, copieVide = false;
    // Rien en mémoire et pas de réponse du serveur (hors ligne, réseau faible) : appli vide + bandeau
    setTimeout(() => {
      if (charge) return;
      charge = videHorsLigne = true; GardeFiche.horsLigne(true);
      indexer(); router();
    }, 6000);
    onSnapshot(collection(db, "users", uid, NOM_APPLI, "donnees", "elements"), { includeMetadataChanges: true }, snap => {
      metaElements = snap.metadata; majSynchro();
      // Copie locale vide au tout premier lancement ≠ « rien du tout » : on attend le serveur
      copieVide = snap.empty && snap.metadata.fromCache;
      if (copieVide && !charge) return;
      if (videHorsLigne && !snap.metadata.fromCache) { videHorsLigne = false; GardeFiche.horsLigne(false); }
      elements = new Map(snap.docs.map(d => [d.id, normaliser(d.id, d.data())]));
      if (!charge) {
        charge = true; indexer(); router();
      } else rafraichir();
      // v0.9.1 : anciennes façades en colonnes et croquis retirés pour de bon (une réécriture efface ces champs), une fois
      if (!nettoye && !snap.metadata.fromCache) {
        nettoye = true;
        const vieux = snap.docs.filter(d => "facade" in d.data() || "croquis" in d.data()).map(d => elements.get(d.id)).filter(Boolean);
        if (vieux.length) ecrire(vieux);
      }
    });
  });
}

async function seConnecter() {
  const fournisseur = new GoogleAuthProvider();
  $("connexion-erreur").hidden = true;
  try { await signInWithPopup(auth, fournisseur); }
  catch (err) {
    if (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment") signInWithRedirect(auth, fournisseur);
    else if (err.code !== "auth/popup-closed-by-user" && err.code !== "auth/cancelled-popup-request") {
      $("connexion-erreur").textContent = "Connexion impossible : " + err.message;
      $("connexion-erreur").hidden = false;
    }
  }
}

function majSynchro() {
  let classe = "ok", ic = "cloud-check", texte = "Synchronisé";
  if (MODE_DEMO) { classe = "off"; ic = "cloud-off"; texte = "Mode démo"; }
  else if (!navigator.onLine) { classe = "off"; ic = "cloud-off"; texte = "Hors ligne"; }
  else if (metaDonnees?.hasPendingWrites || metaElements?.hasPendingWrites) { classe = "attente"; ic = "cloud-up"; texte = "En attente d'envoi"; }
  document.querySelectorAll(".synchro").forEach(el => {
    el.className = "synchro " + classe;
    el.querySelector("use").setAttribute("href", PLANCHE + ic);
    el.querySelector(".synchro-texte").textContent = texte;
  });
}
window.addEventListener("online", majSynchro);
window.addEventListener("offline", majSynchro);

// ---------- 3. Arbre ----------
// Index « parent -> enfants », refait à chaque changement. Un élément dont le parent
// n'existe plus (supprimé sur l'autre appareil) remonte tout en haut au lieu de disparaître.
let parParent = new Map();
function indexer() {
  parParent = new Map();
  for (const e of elements.values()) {
    if (e.archive) continue;   // sortis de l'inventaire : seulement dans l'écran Archive
    const p = elements.has(e.parent) && e.parent !== e.id && !elements.get(e.parent).archive ? e.parent : "";
    if (!parParent.has(p)) parParent.set(p, []);
    parParent.get(p).push(e);
  }
  // Contenants d'abord (par type), puis objets ; alphabétique dans chaque groupe
  for (const [pid, l] of parParent) {
    l.sort((a, b) => (estContenant(b) - estContenant(a)) || (ORDRE_TYPES.indexOf(a.type) - ORDRE_TYPES.indexOf(b.type)) || triNom(a, b));
    // Éléments reliés à la vue de face d'un meuble : dans l'ordre du dessin (de haut en bas, de gauche à droite)
    const v = elements.get(pid)?.vue;
    if (v) {
      const rang = new Map(liensVue(v).map((id, i) => [id, i]));
      l.sort((a, b) => (rang.get(a.id) ?? 1e9) - (rang.get(b.id) ?? 1e9));
    }
    // Ordre choisi à la main : il passe avant tout (les nouveaux, sans ordre, arrivent en bas)
    if (l.some(x => x.ordre != null)) l.sort((a, b) => (a.ordre ?? 1e9) - (b.ordre ?? 1e9));
  }
}
const enfants = id => parParent.get(id) || [];
const estContenant = e => e.type !== "objet" || enfants(e.id).length > 0;
function ancetres(e) {   // du plus haut au parent direct ; garde-fou contre une boucle
  const l = [], vus = new Set([e.id]);
  let p = elements.get(e.parent);
  while (p && !vus.has(p.id)) { vus.add(p.id); l.unshift(p); p = elements.get(p.parent); }
  return l;
}
const cheminTexte = e => ancetres(e).map(a => a.nom).join(" › ");
const cheminComplet = e => [...ancetres(e), e].map(a => a.nom).join(" › ");
// Résultats de recherche : réglage Emplacement « Court » = les deux derniers rangements
const cheminResultat = e => ancetres(e).slice(reglages.chemin === "court" ? -2 : 0).map(a => a.nom).join(" › ");
function descendants(id) {
  const out = [], pile = [id], vus = new Set([id]);
  while (pile.length) for (const k of enfants(pile.pop())) if (!vus.has(k.id)) { vus.add(k.id); out.push(k.id); pile.push(k.id); }
  return out;
}

// ---------- 4. Navigation ----------
// Chaque écran a son adresse (#dans=ID, #fiche=ID, #reglages…), mais on n'empile PAS l'historique
// du navigateur (avant, des pages remplacées faisaient sauter ou bloquer le bouton retour).
// Le bouton retour du téléphone est intercepté et fait un « retour logique », comme un explorateur :
// fermer ce qui est ouvert, sinon remonter au contenant parent ; à l'accueil, il quitte l'appli.
// Technique : une entrée « socle » + une entrée « appli » ; appuyer sur retour fait passer du
// socle à l'appli (événement popstate), on remet l'entrée appli et on fait le retour logique.
let dansId = "";
let hashActuel = "";   // adresse de l'écran affiché (sans le #)
let hashSous = "";     // écran de base sous une fenêtre (fiche, réglages…) : on y revient en la fermant
const COUCHES = ["fiche", "modifier", "ajouter", "deplacer", "sortir", "verifier", "endroit", "boite", "plan", "vue", "reglages", "archive", "etiquettes", "icones", "garder"];
const cleDe = h => String(h).split("=")[0];
function naviguer(adresse) {
  if (history.state?.socle) history.pushState({ appli: 1 }, "", "#" + adresse);   // ré-armer le retour
  else history.replaceState({ appli: 1 }, "", "#" + adresse);
  router();
}
const aller = naviguer, remplacer = naviguer;
// Que fait « retour » maintenant ? (null = rien, on peut quitter l'appli)
function cibleRetour() {
  const cle = cleDe(hashActuel);
  if (cle === "archive" || cle === "etiquettes" || cle === "icones") return "reglages";
  // Pop-up des boîtes : une fiche ouverte par-dessus revient à la boîte ; une sous-boîte revient à la boîte d'avant
  if (cle === "boite" && pileBoites.length > 1) return "boite=" + pileBoites.at(-2).id;
  if (cle !== "boite" && !["plan", "vue", "reglages", "archive", "etiquettes", "icones", "garder"].includes(cle) && COUCHES.includes(cle) && pileBoites.length) return "boite=" + pileBoites.at(-1).id;
  if (COUCHES.includes(cle)) return COUCHES.includes(cleDe(hashSous)) ? "" : hashSous;
  if ($("recherche").value.trim() || filtre || rechercheIci) return "effacer";
  if (onglet !== "maison") return dansId ? "dans=" + dansId : "";
  if (dansId) {
    const e = elements.get(dansId), p = e && elements.get(e.parent);
    return p && !p.archive && !(p.principal && !p.parent) ? "dans=" + p.id : "";
  }
  return null;
}
function retour() {
  if (menuOuvert) { ouvrirMenu(false); return true; }
  if (document.querySelector(".visionneuse")) { document.querySelectorAll(".visionneuse").forEach(v => v.remove()); return true; }
  const conf = $("voile").querySelector(".confirme");
  if (conf) { conf.remove(); return true; }   // retour pendant « Enregistrer ? » = continuer à modifier
  if (voileType === "form" && form && !form.lacher && form.depart && signatureForm() !== form.depart) { demanderQuitter(); return true; }
  if (cleDe(hashActuel) === "garder" && gqPrecedente()) return true;
  if (cleDe(hashActuel) === "etiquettes" && etiq.multi) { etiq.multi = ""; etiq.coches.clear(); etiq.cherche = ""; afficherEtiquettes(); return true; }
  const c = cibleRetour();
  if (c === null) return false;
  if (c === "effacer") { $("recherche").value = ""; filtre = ""; rechercheIci = false; afficherAccueil(); return true; }
  naviguer(c);
  return true;
}
window.addEventListener("popstate", ev => {
  if (!ev.state?.socle) return;
  if (cibleRetour() === null && !menuOuvert && !document.querySelector(".visionneuse")) { history.back(); return; }   // accueil : on quitte
  history.pushState({ appli: 1 }, "", "#" + hashActuel);
  retour();
});
history.replaceState({ socle: 1 }, "", location.href);
history.pushState({ appli: 1 }, "", location.href);

const MODALES = ["reglages", "archive", "etiquettes", "icones", "garder"];
function montrer(nom) {
  document.querySelectorAll(".ecran").forEach(e => {
    const n = e.id.slice(6);
    e.hidden = !(n === nom || (n === "accueil" && MODALES.includes(nom)));
  });
}

let voileType = "", voileId = "";
function ouvrirVoile(html, type, id = "", classe = "") {
  // Redessin du même pop-up (données changées) : pas de nouvelle animation, on garde l'endroit où on avait défilé
  const ancien = $("voile").hidden ? null : $("voile").querySelector(".feuille");
  const meme = ancien && voileType === type && voileId === id;
  $("voile").innerHTML = `<div class="feuille${classe ? " " + classe : ""}${ancien ? " fixe" : ""}">${html}</div>`;
  if (meme) $("voile").firstChild.scrollTop = ancien.scrollTop;
  $("voile").hidden = false;
  voileType = type; voileId = id;
  majViewport();
}
// Clavier ouvert (Android) : seule la zone visible rétrécit ; le voile la suit pour que le pop-up se centre au-dessus
function majViewport() {
  const v = window.visualViewport, voile = $("voile"), boites = $("boites");
  if (!v) return;
  if (!boites.hidden) { boites.style.top = v.offsetTop + "px"; boites.style.height = v.height + "px"; boites.style.bottom = "auto"; placerPile(); }
  if (voile.hidden) return;
  voile.style.top = v.offsetTop + "px";
  voile.style.height = v.height + "px";
  // La case où l'on tape reste visible quand le pop-up rapetisse
  const a = document.activeElement;
  if (a && voile.contains(a) && a.matches("input, textarea")) setTimeout(() => a.scrollIntoView({ block: "nearest" }), 60);
}
// Bulle (statut, tags…) : posée par rapport à l'écran pour ne pas être coupée par le bas d'un pop-up court ;
// s'ouvre vers le haut s'il y a plus de place au-dessus.
function placerBulle() {
  const b = $("voile").querySelector(".fm-bulle");
  if (!b) return;
  const r = b.parentElement.getBoundingClientRect(), H = window.visualViewport?.height || innerHeight, haut = window.visualViewport?.offsetTop || 0;
  const dessous = H - (r.top - haut) - 12, dessus = r.top - haut - 12;
  const enHaut = dessous < 220 && dessus > dessous;
  Object.assign(b.style, { position: "fixed", left: r.left + "px", width: r.width + "px", right: "auto",
    top: enHaut ? "auto" : r.top + 4 + "px", bottom: enHaut ? innerHeight - r.top + 4 + "px" : "auto",
    maxHeight: Math.max(140, Math.min(320, enHaut ? dessus : dessous)) + "px" });
}
document.addEventListener("scroll", () => placerBulle(), true);
window.visualViewport?.addEventListener("resize", placerBulle);
window.visualViewport?.addEventListener("resize", majViewport);
window.visualViewport?.addEventListener("scroll", majViewport);
function fermerVoile() { cancelAnimationFrame(animEndroit); clearTimeout(animEndroit); $("voile").hidden = true; $("voile").innerHTML = ""; voileType = voileId = ""; form = null; }

let dejaOuvert = false;
function router() {
  if (!MODE_DEMO && !uid) return;
  // Réglage « Ouvrir sur : Recherche » : curseur dans la case au lancement
  if (!dejaOuvert) {
    dejaOuvert = true;
    if (reglages.ouverture === "recherche") setTimeout(() => { if (!hashActuel) $("recherche").focus(); }, 80);
  }
  const h = decodeURIComponent(location.hash.slice(1));
  // Écran de base sous une fenêtre : noté ici (et pas dans naviguer) pour suivre aussi les adresses changées autrement
  if (COUCHES.includes(cleDe(h)) && !COUCHES.includes(cleDe(hashActuel))) hashSous = hashActuel;
  hashActuel = h;
  const [cle, val = ""] = h.split("=");
  if (MODALES.includes(cle)) {
    fermerVoile(); montrer(cle);
    if (cle === "reglages") afficherReglages(); else if (cle === "archive") afficherArchive();
    else if (cle === "etiquettes") { etiq.ouvert = etiq.menu = etiq.multi = ""; afficherEtiquettes(); }
    else if (cle === "icones") afficherIconesReglage();
    else if (cle === "garder") { Object.assign(gq, { etape: 0, rep: {}, pile: [], marque: null }); afficherGarder(); }
    afficherMenu();
    return;
  }
  montrer("accueil");
  const avant = dansId;
  if (cle === "dans") dansId = elements.has(val) ? val : "";
  else if (!cle) dansId = "";
  // Autre endroit : la recherche « ici » se referme
  if (avant !== dansId && rechercheIci) { rechercheIci = false; $("recherche").value = ""; }
  // Glissement doux : entrer dans un contenant = la liste arrive de droite, remonter = de gauche
  if (avant !== dansId && !animationsReduites()) {
    const entre = !avant || (elements.get(dansId) && ancetres(elements.get(dansId)).some(a => a.id === avant));
    const dx = entre ? (glissePlein ? innerWidth : 26) : -26;   // « Max » : l'écran de la case arrive de la droite
    const caseQuittee = elements.get(avant)?.type === "case" && elements.get(avant).parent === dansId ? avant : "";
    glissePlein = false;
    if (caseQuittee) requestAnimationFrame(() => sortirCase(caseQuittee));
    requestAnimationFrame(() => {
      ["tete", "plan", "facade", "liste"].forEach(i => $(i).animate(
        [{ transform: `translateX(${dx}px)`, opacity: .35 }, { transform: "none", opacity: 1 }], { duration: 220, easing: "cubic-bezier(.2,.8,.3,1)" }));
      cascadeListe();
    });
  }
  // Onglet du bas : #objets / #escalier ; un endroit ouvert = onglet Maison ; une fiche garde l'onglet en cours
  if (cle === "objets" || cle === "escalier") onglet = cle;
  else if (cle === "dans" || !cle) onglet = "maison";
  if (cle === "plan") { fermerVoile(); fermerEditeurVue(); ouvrirPlan(val); }
  else if (cle === "vue") { fermerVoile(); fermerEditeur(); ouvrirVue(val); }
  else { fermerEditeur(); fermerEditeurVue(); }
  afficherAccueil();
  if (cle === "fiche") { if (voileType !== "fiche" || voileId !== val) ouvrirFiche(val); }
  else if (cle === "modifier") { if (voileType !== "form") ouvrirFormulaire(elements.get(val), null); }
  else if (cle === "ajouter") { if (voileType !== "form") ouvrirFormulaire(null, elements.has(val) ? val : "", typeAjout); typeAjout = ""; }
  else if (cle === "deplacer") { if (voileType !== "deplacer") ouvrirDeplacer(val); }
  else if (cle === "sortir") { if (voileType !== "sortir") ouvrirSortir(val); }
  else if (cle === "endroit") { if (voileType !== "endroit") ouvrirEndroit(val); }
  else if (cle === "verifier") { if (voileType !== "verifier") ouvrirVerifier(val); }
  else if (cle !== "plan" && cle !== "vue") fermerVoile();
  // Boîtes en pop-up : gardées sous une fiche ouverte depuis elles ; fermées en changeant d'écran
  if (cle === "boite") afficherPileBoites(val);
  else if (!COUCHES.includes(cle) || ["plan", "vue", "reglages", "archive", "etiquettes", "icones", "garder"].includes(cle)) fermerBoites(false);
}
// ---------- Relier (plan et vue de face) ----------
// Un élément n'est relié qu'à un seul dessin dans tout l'inventaire (pièce / meuble d'un plan, case / forme
// d'une vue de face). Relier ailleurs le délie d'ici (les autres apparaissent barrés dans la feuille).
function liensPartout(sauf) {   // id d'élément -> où il est relié (sauf dans l'élément « sauf », en cours de modification)
  const m = new Map();
  for (const e of elements.values()) {
    if (e.archive || e.id === sauf) continue;
    if (e.plan) [...e.plan.pieces, ...e.plan.meubles].forEach(x => { if (x.lien) m.set(x.lien, "plan de " + e.nom); });
    morceaux(e.vue).forEach(x => { if (x.lien) m.set(x.lien, "vue de face de " + e.nom); });
  }
  return m;
}
// defaut : le genre proposé d'abord (le reste avec « Tout ») ; ceux rangés dans « ici » en tête
function candidatsLiens(ici, defaut) {
  const ailleurs = liensPartout(ici), dedans = new Set(descendants(ici));
  return [...elements.values()].filter(e => !e.archive && e.id !== ici).map(e => {
    const chemin = cheminTexte(e) || "Tout en haut";
    return { id: e.id, nom: e.nom, ic: icDe(e), chemin, texte: simplifier(e.nom + " " + chemin), defaut: defaut(e), ailleurs: ailleurs.get(e.id) || "", dedans: dedans.has(e.id) };
  }).sort((a, b) => (b.dedans - a.dedans) || a.chemin.localeCompare(b.chemin, "fr") || a.nom.localeCompare(b.nom, "fr"));
}
function delierAilleurs(id, sauf) {
  const maj = [];
  for (const e of elements.values()) {
    if (e.id === sauf) continue;
    if (e.plan && [...e.plan.pieces, ...e.plan.meubles].some(x => x.lien === id)) {
      const plan = JSON.parse(JSON.stringify(e.plan));
      [...plan.pieces, ...plan.meubles].forEach(x => { if (x.lien === id) x.lien = ""; });
      maj.push({ ...e, plan });
    }
    if (liensVue(e.vue).includes(id)) maj.push({ ...(maj.find(x => x.id === e.id) || e), vue: sansLien(e.vue, id) });
  }
  if (maj.length) ecrire(maj);
}
function creerPourLien(nom, type, parent) {
  const e = normaliser(nouvelId(), { nom, type, parent, historique: [], cree: Date.now() });
  ecrire([e]);
  vibrer("succes");
  return e.id;
}

// Mode « Modifier le plan » (plein écran, plan.js). Chaque changement est enregistré dans le lieu.
function ouvrirPlan(id) {
  const lieu = elements.get(id);
  if (!lieu) { remplacer(""); return; }
  if (editeurOuvert()) return;
  ouvrirEditeur(lieu.plan, {
    titre: lieu.nom,
    nom: i => elements.get(i)?.nom || "",
    candidats: () => candidatsLiens(id, e => e.type === "piece" || e.type === "meuble"),
    delier: i => delierAilleurs(i, id),
    // Pièce créée dans le lieu ; meuble créé dans la pièce (reliée) où il est posé, sinon dans le lieu
    creer: (nom, k, dans) => creerPourLien(nom, k === "piece" ? "piece" : "meuble", k === "meuble" && elements.has(dans) ? dans : id),
    enregistrer: plan => { const l = elements.get(id); if (l) ecrire([{ ...l, plan }]); },
    vibrer,
    fermer: () => retour()
  });
}

// ---------- Vue de face (vue.js) ----------
// Montrée dans le meuble, et dans ce qui y est relié (la case s'allume) ; pas plus bas (dans une boîte, inutile)
function trouverVue(cur) {
  if (!cur) return null;
  if (cur.vue) return { meuble: cur, focus: "" };
  const p = elements.get(cur.parent);
  return p?.vue && liensVue(p.vue).includes(cur.id) ? { meuble: p, focus: cur.id } : null;
}
const contenuCase = id => enfants(id).map(x => ({ id: x.id, nom: x.nom, photo: x.photo, cont: estContenant(x), couleur: x.couleur }));
const optionsVue = (o = {}) => ({ nom: i => elements.get(i)?.nom || "", contenu: contenuCase, ...o });
function afficherVue({ meuble, focus }) {
  const zone = $("facade");
  zone.hidden = false;
  if (reglages.planReplie) {
    zone.innerHTML = `<button class="plan-replie" data-action="plan-replier"><span class="h4">Vue de face</span>${icone("chevron-down")}</button>`;
    return;
  }
  zone.innerHTML = `<div class="vf-hote">${vueHTML(meuble.vue, optionsVue({ W: zone.clientWidth || 364, maxH: 420, focus }))}</div>
    <div class="plan-outils"><button class="btn-icone petit" data-vue-edit="${meuble.id}" aria-label="Modifier la vue de face">${icone("pencil")}</button>
      <button class="btn-icone petit" data-action="plan-replier" aria-label="Replier">${icone("chevron-up")}</button></div>`;
  ajusterEtiquettes(zone);
}
function ouvrirVue(id) {
  const m = elements.get(id);
  if (!m) { remplacer(""); return; }
  if (editeurVueOuvert()) return;
  ouvrirEditeurVue(m.vue, {
    titre: m.nom,
    nom: i => elements.get(i)?.nom || "",
    enregistrer: vue => { const x = elements.get(id); if (x) ecrire([{ ...x, vue }]); },
    relier: {
      candidats: () => candidatsLiens(id, e => e.type === "case"),
      delier: i => delierAilleurs(i, id),
      creer: nom => creerPourLien(nom, "case", id)
    },
    vibrer,
    fermer: () => retour()
  });
}

// Plan au-dessus de la liste : celui du lieu (élément tout en haut), recentré sur la pièce reliée
const lieuPrincipal = () => [...elements.values()].find(e => e.principal && !e.archive && !e.parent && e.type === "lieu");
// accueil : le plan du lieu principal ne se replie pas (c'est le chemin vers les pièces)
function afficherPlan(cur, accueil) {
  const zone = $("plan");
  const lieu = cur ? (ancetres(cur)[0] || cur) : null;
  // Pas de plan dessiné : rien (« Dessiner le plan » est dans le menu ⋯ du lieu, et sur l'accueil)
  if (!lieu || planVide(lieu.plan)) { zone.hidden = true; return; }
  zone.hidden = false;
  zone.className = "plan-zone";
  if (reglages.planReplie && !accueil) {
    zone.innerHTML = `<button class="plan-replie" data-action="plan-replier"><span class="h4">Plan</span>${icone("chevron-down")}</button>`;
    return;
  }
  const chaine = [cur, ...ancetres(cur).reverse()].map(x => x.id);
  const rot = lireRotation(lieu.id);
  zone.dataset.lieu = lieu.id;
  // Couleur des meubles : seulement dans une pièce (sur le plan complet, ça chargerait trop)
  zone.innerHTML = planHTML(lieu.plan, { chaine, W: zone.clientWidth || 360, H: 230, rot, couleur: !accueil && cur.type === "piece" ? couleurDe : null })
    // Boussole (comme une carte) : visible quand le plan est tourné ; la toucher remet le nord en haut
    + `<button class="boussole" data-action="nord" aria-label="Remettre le nord en haut"${Math.abs(rot) < 1 ? " hidden" : ""}><svg viewBox="0 0 24 24" style="transform:rotate(${rot}deg)"><path class="b-nord" d="M12 3l4 9h-8z"/><path class="b-sud" d="M12 21l-4-9h8z"/></svg></button>`
    + `<div class="plan-outils"><button class="btn-icone petit" data-plan-edit="${lieu.id}" aria-label="Modifier le plan">${icone("pencil")}</button>
       ${accueil ? "" : `<button class="btn-icone petit" data-action="plan-replier" aria-label="Replier">${icone("chevron-up")}</button>`}</div>`;
}
window.addEventListener("hashchange", router);

// Données changées (ici ou sur l'autre appareil) : on redessine sans fermer ce qui est ouvert
function rafraichir() {
  indexer();
  if (!$("ecran-etiquettes").hidden && !["etiq-nom", "multi-cherche"].includes(document.activeElement?.id)) afficherEtiquettes();
  if (!$("ecran-icones").hidden) afficherIconesReglage();
  if ($("ecran-accueil").hidden) return;
  afficherAccueil();
  if (voileType === "fiche") { if (elements.has(voileId)) ouvrirFiche(voileId); else retour(); }
  if (pileBoites.length) majBoites();
}

// ---------- 5. Affichage ----------
// v0.9 : accueil = lieu principal (plan + pièces en puces) + autres lieux en tuiles + récents ;
// dans un endroit = en-tête (← nom, chemin, loupe, ⋯), visuel (vue de face / plan), contenants
// en tuiles (aperçu du contenu), objets en lignes. Le plan n'est montré que dans un lieu ou une pièce.

const vignette = e => e.photo
  ? `<img class="vign" src="${e.photo}" alt="">`
  : `<span class="vign t-${e.type}${e.couleur ? " coul-" + e.couleur : ""}">${icone(icDe(e))}</span>`;

// Pastilles (à ranger, introuvable, mobile) et quantité « ×6 »
const pastilleHTML = s => `<span class="pastille" style="--c:${couleurHex(s.couleur)}">${echapper(s.nom)}</span>`;
const pastillesHTML = e => [statutDe(e.etat), e.mobile ? statutDe("mobile") : null].filter(Boolean).map(pastilleHTML).join("");
const qteHTML = e => e.quantite != null ? `<span class="qte">×${e.quantite}</span>` : "";
// avecChemin : résultat de recherche, l'emplacement complet est écrit en entier (sur 2 lignes s'il le faut).
// niv : « Tout montrer », ligne décalée selon la profondeur.
function ligneHTML(e, avecChemin, niv) {
  const cont = estContenant(e);
  const sous = avecChemin ? (cheminResultat(e) || (e.mobile ? "" : "Tout en haut")) : niv != null ? e.sertA : (e.sertA || e.note.split("\n")[0]);
  return `<div class="ligne${cont ? " contenant" : ""}${e.quantite === 0 ? " epuise" : ""}${niv ? " arbre" : ""}" data-id="${e.id}"${niv ? ` style="--niv:${niv}"` : ""}>${vignette(e)}
    <div class="l-txt"><span class="l-nom"><span class="l-n">${echapper(e.nom)}</span>${qteHTML(e)}${pastillesHTML(e)}</span>${sous ? `<span class="l-sous${avecChemin ? " chemin" : ""}">${avecChemin ? icone("map-pin") : ""}${echapper(sous)}</span>` : ""}</div>
    ${cont && !avecChemin ? icone("chevron-right") : ""}</div>`;
}
// Tuile d’un contenant : nom + « sert à » (v0.9.6 : plus de compte d’objets).
// data-k = clé commune tuile / carte ouverte / ligne, pour que l'animation fasse glisser l'une vers l'autre.
function tuileHTML(e) {
  return `<div class="tuile${e.couleur ? " coul-" + e.couleur : ""}" data-id="${e.id}" data-k="${e.id}">
    <div class="t-haut">${vignette(e)}<b class="t-nom">${echapper(e.nom)}${qteHTML(e)}</b></div>
    ${statutDe(e.etat) || e.mobile ? `<span class="t-pastilles">${pastillesHTML(e)}</span>` : ""}
    ${e.sertA ? `<span class="t-sert">${echapper(e.sertA)}</span>` : ""}
  </div>`;
}
// « Tout montrer » : le contenant devient une carte pleine largeur avec tout son contenu, décalé par niveau.
// Chaque ligne porte la couleur de son contenant (trait-guide à gauche).
function boiteHTML(e) {
  const dedans = (p, n) => enfants(p.id).flatMap(x => [
    ligneHTML(x, false, 0).replace('class="ligne', `data-k="${x.id}" style="--n:${n}" class="ligne b-ligne${p.couleur ? " coul-" + p.couleur : ""}`),
    ...dedans(x, n + 1)]);
  return `<div class="boite${e.couleur ? " coul-" + e.couleur : ""}" data-k="${e.id}">
    <div class="b-tete" data-id="${e.id}">${vignette(e)}<span class="b-nom"><b>${echapper(e.nom)}${qteHTML(e)}</b>${e.sertA ? `<span>${echapper(e.sertA)}</span>` : ""}</span></div>
    ${dedans(e, 1).join("")}</div>`;
}
// Puces-filtres sous la recherche (seulement s'il y a quelque chose à montrer)
let filtre = "";
const aLeStatut = (e, id) => id === "mobile" ? e.mobile : e.etat === id;
function afficherFiltres(visible) {
  const actifs = [...elements.values()].filter(e => !e.archive);
  const puces = donnees.statuts.map(s => [s, actifs.filter(e => aLeStatut(e, s.id)).length]).filter(([s, n]) => n || filtre === s.id);
  if (filtre && !puces.some(([s]) => s.id === filtre)) filtre = "";
  $("filtres").hidden = !visible || !puces.length;
  $("filtres").innerHTML = puces.map(([s, n]) => `<button class="filtre" style="--c:${couleurHex(s.couleur)}" data-filtre="${s.id}" aria-pressed="${filtre === s.id}">${echapper(s.nom)} <b>${n}</b></button>`).join("");
}

let aSurligner = "";
let toutMontrer = false;    // « Tout montrer » : reste actif d'un contenant à l'autre jusqu'à « Replier »
let rechercheIci = false;   // dans un endroit, la recherche est repliée (loupe en haut) et ne cherche que dedans

// ---------- Ajout rapide (barre du bas, dans un endroit) ----------
// Pendant le rangement : taper un nom, Entrée, c'est rangé ici ; le clavier reste ouvert pour le suivant.
// Le type est deviné d'après l'endroit (pièce dans un lieu, meuble dans une pièce, objet ailleurs) et se change à gauche.
const ar = { dans: null, photo: "" };
function majAjoutRapide(tete) {
  $("ajout-rapide").hidden = false;
  if (ar.dans !== tete.id) {   // nouvel endroit : type deviné à nouveau
    ar.dans = tete.id;
    $("ar-type").innerHTML = ORDRE_TYPES.map(t => `<option value="${t}">${TYPES[t].nom}</option>`).join("");
    $("ar-type").value = TYPE_PROPOSE[tete.type];
  }
  majBarreAjout();
}
function majBarreAjout() {
  const tete = elements.get(ar.dans);
  $("ar-nom").placeholder = tete ? `Ajouter dans ${tete.nom}` : "Ajouter";
  $("ar-photo").innerHTML = ar.photo ? `<img src="${ar.photo}" alt="">` : icone("camera");
  $("ar-ok").hidden = !$("ar-nom").value.trim();
  $("ar-type-b").innerHTML = (TYPES[$("ar-type").value]?.nom || "Objet") + icone("chevron-down");
}
// Choix du type dans les barres d'ajout (en bas de l'écran, ou d'une boîte) : petite bulle au-dessus du bouton
let choixType = null;   // { bouton, bulle }
function ouvrirChoixType(bouton) {
  const ouvert = choixType?.bouton === bouton;
  fermerChoixType();
  if (ouvert) return;
  const pb = bouton.closest(".pb-ajout"), courant = pb ? pb.dataset.type : $("ar-type").value;
  const d = document.createElement("div");
  d.className = "fm-panneau fm-bulle choix-type";
  d.innerHTML = `<div class="fm-liste">${ORDRE_TYPES.map(t => `<button type="button" data-type-choisi="${t}" aria-pressed="${t === courant}">${icone(TYPES[t].ic)}<span>${TYPES[t].nom}</span>${t === courant ? icone("check") : ""}</button>`).join("")}</div>`;
  document.body.appendChild(d);
  const r = bouton.getBoundingClientRect();
  Object.assign(d.style, { position: "fixed", left: Math.max(8, Math.min(r.left, innerWidth - 208)) + "px", right: "auto", width: "200px",
    top: "auto", bottom: innerHeight - r.top + 6 + "px", maxHeight: Math.max(160, Math.min(330, r.top - 12)) + "px", zIndex: 60 });
  choixType = { bouton, bulle: d };
  vibrer("tic");
}
function fermerChoixType() { choixType?.bulle.remove(); choixType = null; }
function choisirType(t) {
  const { bouton } = choixType, pb = bouton.closest(".pb-ajout");
  if (pb) { pb.dataset.type = t; bouton.innerHTML = TYPES[t].nom + icone("chevron-down"); pb.querySelector(".pb-nom").focus(); }
  else { $("ar-type").value = t; majBarreAjout(); }
  fermerChoixType();
  vibrer("tic");
}
function ajouterRapide() {
  const nom = $("ar-nom").value.trim();
  if (!nom || !elements.has(ar.dans)) return;
  const e = normaliser(nouvelId(), { nom, type: $("ar-type").value, parent: ar.dans, photo: ar.photo, historique: [], cree: Date.now() });
  aSurligner = e.id;
  ecrire([e]);
  $("ar-nom").value = ""; ar.photo = "";
  majBarreAjout();
  vibrer("succes");
  afficherToast(`Ajouté : ${nom}`, () => effacer([e.id]));
}

// ---------- Menu latéral ----------
// ☰ ou glisser (réglage « Glisser le menu » : bord / partout / non). Sur PC large : colonne fixe (CSS).
// Remonter d'un cran = Retour du tel ou le chemin sous le titre ; le menu sert à sauter plus loin.
let menuOuvert = false;
const menuFixe = () => matchMedia("(min-width: 1000px)").matches;
function afficherMenu() {
  const m = $("menu"), cle = cleDe(hashActuel), modale = MODALES.includes(cle);
  const cur = !modale && onglet === "maison" ? elements.get(dansId) : null;
  const it = (aller, ic, nom, on, pad = 0) =>
    `<button class="it${on ? " on" : ""}" data-menu-aller="${aller}"${pad ? ` style="padding-left:${14 + pad * 16}px"` : ""}>${icone(ic)}<span>${echapper(nom)}</span></button>`;
  let h = `<div class="m-haut"><img src="icones/icone.svg" alt="">Inventaire</div>
    ${it("", "home", "Accueil", !modale && !cur && onglet === "maison")}
    ${it("liste", "liste-chemin", "Liste", !modale && onglet !== "maison")}`;
  if (cur) {
    // Le lieu principal = l'accueil (comme la maison du chemin)
    const ch = [...ancetres(cur), cur];
    h += `<div class="m-sep"></div><div class="h4 m-h4">Vous êtes ici</div>` +
      ch.map((a, i) => it(a.principal && !a.parent ? "" : "dans=" + a.id, a.principal && !a.parent ? "home" : icDe(a), a.nom, a === cur, i)).join("");
  }
  h += `<div class="m-bas"><div class="m-sep"></div>${it("garder", "question", "Je garde ?", cle === "garder")}${it("reglages", "settings", "Réglages", modale && cle !== "garder")}</div>`;
  m.innerHTML = h;
}
function ouvrirMenu(oui) {
  if (menuFixe()) oui = false;
  menuOuvert = oui;
  const m = $("menu");
  m.style.transform = ""; $("menu-voile").style.opacity = "";
  m.classList.toggle("ouvert", oui);
  $("menu-voile").hidden = !oui;
  document.documentElement.classList.toggle("menu-ouvert", oui);
  if (oui) { afficherMenu(); vibrer("tic"); }
}
$("menu-voile").addEventListener("click", () => ouvrirMenu(false));
$("menu").addEventListener("click", ev => {
  const b = ev.target.closest("[data-menu-aller]");
  if (!b) return;
  ev.stopPropagation();
  const a = b.dataset.menuAller;
  ouvrirMenu(false);
  fermerVoile();
  if (a === "liste") naviguer(reglages.vueTout === "escalier" ? "escalier" : "objets");
  else naviguer(a);
  window.scrollTo(0, 0);
});
// Glisser : le menu suit le doigt, s'ouvre si on a tiré plus d'un tiers. Pas sur le plan (il se déplace au doigt).
(() => {
  let g = null;
  const BORD = 28;
  const largeur = () => $("menu").offsetWidth || 300;
  document.addEventListener("touchstart", ev => {
    g = null;
    const mode = reglages.glisserMenu || "bord";
    if (ev.touches.length !== 1 || menuFixe()) return;
    const t = ev.touches[0];
    if (menuOuvert) { g = { x: t.clientX, y: t.clientY, t: Date.now(), fermer: true }; return; }
    if (mode === "non" || $("ecran-accueil").hidden || MODALES.includes(cleDe(hashActuel)) || !$("voile").hidden || !$("boites").hidden) return;
    if (mode === "bord" ? t.clientX > BORD
      : ev.target.closest("#plan, #facade, .plan-hote, .plan-zone, .facade-zone, input, textarea, .t-fil, .puces-pieces, .seg, .filtres")) return;
    g = { x: t.clientX, y: t.clientY, t: Date.now() };
  }, { passive: true });
  document.addEventListener("touchmove", ev => {
    if (!g) return;
    const t = ev.touches[0], dx = t.clientX - g.x, dy = t.clientY - g.y;
    if (!g.suit) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      // Geste vertical, trop lent (appui long = glisser un objet) ou dans le mauvais sens : on laisse faire
      if (Math.abs(dy) > Math.abs(dx) * .8 || Date.now() - g.t > 350 || (g.fermer ? dx > 0 : dx < 0)) { g = null; return; }
      g.suit = true;
      const m = $("menu");
      m.classList.add("tire"); m.classList.add("ouvert");
      $("menu-voile").hidden = false;
    }
    ev.preventDefault();
    const L = largeur(), pos = g.fermer ? Math.min(0, dx) : Math.min(0, dx - L);
    $("menu").style.transform = `translateX(${pos}px)`;
    $("menu-voile").style.opacity = String(1 + pos / L);
    g.pos = pos;
  }, { passive: false });
  document.addEventListener("touchend", () => {
    if (!g?.suit) { g = null; return; }
    $("menu").classList.remove("tire");
    ignorerClic = true; setTimeout(() => { ignorerClic = false; }, 50);
    ouvrirMenu(g.pos > -largeur() * (g.fermer ? .3 : .67));
    g = null;
  });
})();

// En-tête : accueil (☰ + logo), « Tout » (☰ + mode), ou dans un endroit (☰ nom + chemin, loupe, œil)
function afficherTete(cur) {
  let h;
  if (onglet !== "maison") {
    h = `<button class="btn-icone b-menu" data-action="menu" aria-label="Menu">${icone("menu")}</button><b class="t-seul">Tout</b>
      <div class="seg seg-ic">${[["liste", "liste-chemin", "Liste avec l'emplacement"], ["compacte", "liste-compacte", "Liste compacte"], ["escalier", "escalier", "Escalier"]].map(([k, ic, n]) => `<button data-onglet="${k}" aria-label="${n}" title="${n}" aria-pressed="${k === modeTout()}">${icone(ic)}</button>`).join("")}</div>`;
  } else if (cur) {
    const anc = ancetres(cur), meuble = cur.type === "case" ? elements.get(cur.parent) : null;
    // Case d'un meuble : le meuble en titre, la case en sous-titre bien visible (le chemin est dans la zone « Sortir » en glissant)
    const titre = meuble
      ? `<div class="t-titre"><b data-fiche="${meuble.id}">${echapper(meuble.nom)}</b><span class="case-titre" data-fiche="${cur.id}">${icone(icDe(cur))}${echapper(cur.nom)}</span></div>`
      : `<div class="t-titre"><b data-fiche="${cur.id}">${echapper(cur.nom)}</b>
        <span class="t-fil">${anc.length ? anc.map(a => a.principal && !a.parent
            // lieu principal = l'accueil : une maison. data-dans garde l'id pour y déposer en glissant ; le toucher ramène à l'accueil
            ? `<button class="fil-bout" data-dans="${a.id}" data-accueil aria-label="${echapper(a.nom)}">${icone("home")}</button>`
            : `<button class="fil-bout" data-dans="${a.id}">${echapper(a.nom)}</button>`).join(`<span class="sep">›</span>`)
          : `<button class="fil-bout" data-dans="">${icone("home")}Accueil</button>`}</span></div>`;
    // Icône ou photo du contenant devant le titre : la toucher (ou le titre) ouvre sa fiche
    const tv = meuble || cur;
    h = `<button class="btn-icone b-menu" data-action="menu" aria-label="Menu">${icone("menu")}</button>
      <button class="t-vign" data-fiche="${tv.id}" aria-label="Fiche de ${echapper(tv.nom)}">${vignette(tv)}</button>${titre}
      <button class="btn-icone" data-action="chercher-ici" aria-label="Chercher ici" aria-pressed="${rechercheIci}">${icone("search")}</button>
      <button class="btn-icone" data-fiche="${cur.id}" aria-label="Voir la fiche">${icone("eye")}</button>`;
  } else {
    h = `<button class="btn-icone b-menu" data-action="menu" aria-label="Menu">${icone("menu")}</button>
      <h1 class="logo"><img src="icones/icone.svg" alt="">Inventaire</h1>`;
  }
  $("tete").innerHTML = h;
  $("tete").className = "tete" + (cur && onglet === "maison" ? " dans" : "");
  afficherMenu();
  const fil = $("tete").querySelector(".t-fil");
  if (fil) fil.scrollLeft = fil.scrollWidth;
}

function afficherAccueil() {
  const q = $("recherche").value.trim();
  const cur = elements.get(dansId) || null;
  $("effacer-recherche").hidden = !q;
  afficherTete(cur);
  // Le plan d'accueil a pu être posé dans la carte du lieu principal : on le remet à sa place avant de redessiner
  $("facade").before($("plan"));
  ["plan", "facade", "fab", "ajout-rapide"].forEach(i => { $(i).hidden = true; });
  const ici = cur && onglet === "maison";
  $("zone-recherche").hidden = ici && !rechercheIci && !q;
  $("recherche").placeholder = ici ? `Chercher dans ${cur.nom}` : "Où est… ?";
  // Section « Tout » : Objets ou Escalier (avec une recherche, l'escalier laisse la place aux résultats)
  const autre = onglet === "objets" || (onglet === "escalier" && !q);
  $("vue-onglet").hidden = $("onglet-outils").hidden = !autre;
  $("liste").hidden = autre;
  if (autre) {
    $("filtres").hidden = true;
    if (onglet === "objets") afficherObjets(q); else afficherEscalier();
    return;
  }
  afficherFiltres(!cur || !!filtre);
  if (q || filtre) { afficherResultats(q, ici ? cur : null); return; }
  if (cur) afficherDans(cur); else afficherMaison();
  if (aSurligner) {
    const l = $("liste").querySelector(`[data-id="${aSurligner}"]`);
    if (l) { l.classList.add("eclair"); l.scrollIntoView({ block: "center" }); }
    aSurligner = "";
  }
}

// Accueil : lieu principal (plan, pièces), autres lieux, objets rangés récemment
function afficherMaison() {
  const principal = lieuPrincipal(), lieux = enfants("").filter(estContenant);
  $("fab").hidden = false;
  $("liste").dataset.depot = "";
  let html = "";
  if (!lieux.length) html += `<div class="bienvenue"><img src="icones/icone.svg" alt=""><button class="btn plein" data-ajout-type="lieu">${icone("plus")}Ajouter un lieu</button></div>`;
  const avecPlan = principal && !planVide(principal.plan);
  if (principal) {
    const pieces = enfants(principal.id);
    html += `<section class="carte-lieu">
      <button class="cl-tete" data-dans="${principal.id}">${vignette(principal)}<span class="cl-nom"><b>${echapper(principal.nom)}</b>${principal.sertA ? `<span>${echapper(principal.sertA)}</span>` : ""}</span>${icone("chevron-right")}</button>
      ${avecPlan ? `<div class="plan-hote"></div>` : `<button class="plan-nouveau" data-plan-edit="${principal.id}">${icone("pencil")}Dessiner le plan</button>`}
      ${pieces.length ? (avecPlan
        ? `<div class="puces-pieces">${pieces.map(p => `<button class="puce-piece" data-dans="${p.id}">${icone(icDe(p))}${echapper(p.nom)}</button>`).join("")}</div>`
        : `<div class="tuiles">${pieces.map(tuileHTML).join("")}</div>`) : ""}
    </section>`;
  }
  const autres = lieux.filter(e => e !== principal);
  if (autres.length) html += (principal ? `<div class="groupe-titre h4">Autres lieux</div>` : "") + `<div class="tuiles">${autres.map(tuileHTML).join("")}</div>`;
  const recents = [...elements.values()].filter(e => !e.archive && e.type === "objet" && !enfants(e.id).length)
    .sort((a, b) => dateActivite(b) - dateActivite(a)).slice(0, 5);
  if (recents.length) html += `<div class="groupe-titre h4">Récents</div>` + recents.map(e => ligneHTML(e, true)).join("");
  $("liste").innerHTML = html;
  if (avecPlan) { $("liste").querySelector(".plan-hote").appendChild($("plan")); afficherPlan(principal, true); }
}

// Dans un endroit : son visuel puis son contenu
function afficherDans(cur) {
  $("liste").dataset.depot = cur.id;
  const vue = trouverVue(cur);
  if (vue) afficherVue(vue);
  else if (cur.type === "lieu" || cur.type === "piece") afficherPlan(cur, false);
  const kids = enfants(cur.id), conts = kids.filter(estContenant), objs = kids.filter(e => !estContenant(e));
  const aDeplier = conts.some(e => enfants(e.id).length);
  let html = cur.sertA ? `<p class="sert">${echapper(cur.sertA)}</p>` : "";
  if (!kids.length) html += `<div class="vide">Vide</div>`;
  if (conts.length) {
    // Titre selon ce qu'il y a (« Boîtes », « Meubles »… ou « Rangements » si mélangé) + bouton Tout montrer à droite
    const types = new Set(conts.map(e => e.type)), t = types.size === 1 ? [...types][0] : "";
    const titre = !t ? "Rangements" : t === "lieu" ? "Lieux" : TYPES[t].nom + "s";
    if (aDeplier || objs.length) html += `<div class="rang"><span class="h4">${titre}</span>${aDeplier
      ? `<button class="chip" data-action="tout-montrer" aria-pressed="${toutMontrer}">${toutMontrer ? "Replier" : "Tout montrer"}${icone("chevron-down")}</button>` : ""}</div>`;
    html += `<div class="tuiles">${conts.map(e => toutMontrer && enfants(e.id).length ? boiteHTML(e) : tuileHTML(e)).join("")}</div>`;
  }
  if (objs.length) html += (conts.length ? `<div class="groupe-titre h4">Objets</div>` : "") + `<div class="objets" data-k="objets">${objs.map(e => ligneHTML(e).replace('class="ligne', `data-k="${e.id}" class="ligne`)).join("")}</div>`;
  $("liste").innerHTML = html;
  if (reglages.ajout !== "menu") majAjoutRapide(cur);   // réglage « Ajouter » : barre en bas, ou seulement par le menu ⋯
}

// FLIP (v0.9.5) : on note la place de chaque morceau [data-k], on redessine, puis chacun glisse de l'ancienne
// place à la nouvelle. Ce qui grandit (tuile → carte) se dévoile par un masque ; ce qui est nouveau arrive en cascade.
// Un enfant retire le déplacement de son parent, sinon il bougerait deux fois.
function rendreAnime(redessiner) {
  if (animationsReduites()) { redessiner(); return; }
  const avant = new Map([...$("liste").querySelectorAll("[data-k]")].map(n => [n.dataset.k, n.getBoundingClientRect()]));
  redessiner();
  const deltas = new Map(); let i = 0;
  $("liste").querySelectorAll("[data-k]").forEach(n => {
    const r0 = avant.get(n.dataset.k), r = n.getBoundingClientRect();
    const p = n.parentElement.closest("[data-k]"), dp = (p && deltas.get(p)) || [0, 0];
    if (!r0) {
      deltas.set(n, [0, 0]);
      n.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 280, delay: 110 + Math.min(i++, 14) * 22, easing: "ease-out", fill: "backwards" });
      return;
    }
    const dx = r0.left - r.left, dy = r0.top - r.top;
    deltas.set(n, [dx, dy]);
    const de = { transform: `translate(${dx - dp[0]}px, ${dy - dp[1]}px)` }, a = { transform: "none" };
    if (r.width > r0.width + 2 || r.height > r0.height + 2) {
      de.clipPath = `inset(0 ${Math.max(0, r.width - r0.width)}px ${Math.max(0, r.height - r0.height)}px 0 round 12px)`;
      a.clipPath = "inset(0 0 0 0 round 12px)";
    }
    if (dx || dy || de.clipPath) n.animate([de, a], { duration: 400, easing: "cubic-bezier(.2,.8,.2,1)" });
  });
}
// Arrivée dans un endroit : les morceaux de la liste montent en cascade
function cascadeListe() {
  if (animationsReduites()) return;
  [...$("liste").querySelectorAll(":scope > .rang, :scope > .groupe-titre, .tuiles > *, .objets > .ligne")].slice(0, 16).forEach((n, i) =>
    n.animate([{ opacity: 0, transform: "translateY(10px)" }, { opacity: 1, transform: "none" }], { duration: 340, delay: 40 + i * 35, easing: "cubic-bezier(.2,.8,.2,1)", fill: "backwards" }));
}

// ---------- Ouvrir : boîte en pop-up, case en plein écran animé (v0.9.3) ----------
// Animations : « Complètes » = la carte grandit depuis la tuile touchée / le tiroir grandit jusqu'à l'écran ;
// « Max » = couvercle qui s'ouvre / tiroir qui sort ; « Simples » (ou moins d'animations du téléphone) = rien.
let sourceOuverture = null;   // rectangle de ce qu'on vient de toucher (l'animation part de là)
const animMax = () => reglages.animations === "max" && !animationsReduites();
function ouvrirElement(e, source) {
  if (!e) return;
  sourceOuverture = source?.getBoundingClientRect?.() || null;
  // Boîte (ou objet qui contient des choses) : pop-up de son contenu ; boîte vide : directement sa fiche
  if (e.type === "boite" || (e.type === "objet" && enfants(e.id).length)) aller((enfants(e.id).length ? "boite=" : "fiche=") + e.id);
  else if (!estContenant(e)) aller("fiche=" + e.id);
  else if (e.type === "case" && source && !animationsReduites()) entrerCase(e, source);
  else aller("dans=" + e.id);
}

// Case : « Complètes » = le tiroir grandit jusqu'à remplir l'écran ; « Max » = il sort vers soi, puis l'écran glisse de la droite
let glissePlein = false;
function entrerCase(e, source) {
  const r = source.getBoundingClientRect();
  if (animMax()) {
    source.style.zIndex = 3;
    source.animate([{ transform: "none" }, { transform: "translateY(6px) scale(1.3)", boxShadow: "0 14px 24px rgba(0,0,0,.3)" }],
      { duration: 210, easing: "cubic-bezier(.2,1.3,.4,1)", fill: "forwards" }).finished.then(() => { glissePlein = true; aller("dans=" + e.id); });
    return;
  }
  const z = document.createElement("div");
  z.className = "zoom-case";
  z.innerHTML = `<b>${echapper(e.nom)}</b>`;
  Object.assign(z.style, { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
  document.body.appendChild(z);
  z.animate([{ left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px", borderRadius: "4px" },
    { left: "0px", top: "0px", width: innerWidth + "px", height: innerHeight + "px", borderRadius: "0px" }],
    { duration: 300, easing: "cubic-bezier(.3,.8,.3,1)", fill: "forwards" }).finished.then(() => {
    aller("dans=" + e.id);
    z.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170, fill: "forwards" }).finished.then(() => z.remove());
  });
}
// Retour d'une case vers son meuble (« Complètes ») : l'écran se rétrécit vers la case
function sortirCase(caseId) {
  if (animationsReduites() || animMax()) return;
  const cible = document.querySelector(`.vf [data-lien="${caseId}"]`) || document.querySelector(`#liste [data-id="${caseId}"]`);
  if (!cible) return;
  const r = cible.getBoundingClientRect(), z = document.createElement("div");
  z.className = "zoom-case";
  Object.assign(z.style, { left: "0px", top: "0px", width: innerWidth + "px", height: innerHeight + "px" });
  document.body.appendChild(z);
  z.animate([{ left: "0px", top: "0px", width: innerWidth + "px", height: innerHeight + "px", opacity: .9 },
    { left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px", opacity: .15 }],
    { duration: 260, easing: "cubic-bezier(.5,0,.6,1)", fill: "forwards" }).finished.then(() => z.remove());
}

// Boîtes : pop-ups empilés (une boîte dans la boîte s'ouvre par-dessus). Adresse #boite=ID, la pile est gardée ici.
let pileBoites = [];   // [{ id, depuis: rectangle de départ }]
function afficherPileBoites(id) {
  if (!elements.has(id)) { fermerBoites(true); return; }
  const i = pileBoites.findIndex(b => b.id === id);
  if (i >= 0) { majBoites(pileBoites.splice(i + 1)); return; }   // retour vers une boîte déjà ouverte
  const haut = pileBoites.at(-1);
  const partis = haut && !descendants(haut.id).includes(id) ? pileBoites.splice(0) : [];   // une autre boîte : nouvelle pile
  pileBoites.push({ id, depuis: sourceOuverture });
  sourceOuverture = null;
  majBoites(partis, true);
}
function fermerBoites(vite) {
  if (!pileBoites.length && $("boites").hidden) return;
  const partis = vite ? [] : pileBoites.slice();
  pileBoites = [];
  majBoites(partis);
}
function majBoites(partis = [], nouvelle = false) {
  const couche = $("boites"), fond = couche.querySelector(".pb-fond");
  partis.forEach(p => fermerCarte(couche.querySelector(`.pb[data-boite="${p.id}"]:not(.part)`), p.depuis));
  pileBoites = pileBoites.filter(b => elements.has(b.id));
  if (!pileBoites.length) {
    fond.classList.remove("on");
    const fin = () => { if (!pileBoites.length) { couche.hidden = true; couche.querySelectorAll(".pb").forEach(c => c.remove()); } };
    partis.length && !animationsReduites() ? setTimeout(fin, 260) : fin();
    return;
  }
  couche.hidden = false;
  requestAnimationFrame(() => fond.classList.add("on"));
  couche.querySelectorAll(".pb:not(.part)").forEach(c => { if (!pileBoites.some(b => b.id === c.dataset.boite)) c.remove(); });
  pileBoites.forEach((b, i) => {
    let c = couche.querySelector(`.pb[data-boite="${b.id}"]:not(.part)`);
    const neuve = !c;
    if (neuve) { c = document.createElement("div"); c.className = "pb"; c.dataset.boite = b.id; couche.appendChild(c); }
    remplirCarte(c, b.id, i);
    c.classList.toggle("dessous", i < pileBoites.length - 1);
    if (neuve && nouvelle) animerCarte(c, b.depuis);
  });
  // Lâcher un objet sur le fond = le ranger dans ce qui est en dessous (boîte d'avant, ou l'écran ouvert)
  fond.dataset.depot = pileBoites.length > 1 ? pileBoites.at(-2).id : dansId;
  placerPile();
}
// Pop-up d'une boîte (v0.10.1) : même haut que la fiche (teinte, vignette, chemin | catégorie), contenu en liste
// (glisser possible), barre d'ajout en bas. ⛶ = plein écran, œil = fiche. Pas de croix : on ferme en touchant à côté.
function remplirCarte(c, id, niveau) {
  const e = elements.get(id), kids = enfants(id);
  if (!c.firstChild) c.innerHTML = `<div class="pb-tete"></div><div class="pb-corps"></div>
    <form class="pb-ajout" autocomplete="off" data-type="objet"><button type="button" class="ty-choix" data-choix-type>${TYPES.objet.nom}${icone("chevron-down")}</button>
      <input class="pb-nom" maxlength="80" enterkeyhint="send" aria-label="Nom"><button type="submit" class="btn-icone ar-ok" aria-label="Ajouter">${icone("plus")}</button></form>`;
  c.style.setProperty("--niv", niveau);
  c.className = c.className.replace(/\s*coul-\S+/g, "") + (e.couleur ? " coul-" + e.couleur : "");
  c.querySelector(".pb-tete").innerHTML = `${niveau ? `<button class="btn-icone pb-retour" data-pb="retour" aria-label="Retour">${icone("arrow-left")}</button>` : ""}
    <button class="pb-vign" data-fiche="${id}" aria-label="Fiche">${vignette(e)}</button>
    <div class="fx-titre"><div class="fx-nom-l"><b data-fiche="${id}">${echapper(e.nom)}</b>
      <button class="btn-icone" data-pb="plein" aria-label="Plein écran">${icone("maximize")}</button>
      <button class="btn-icone" data-fiche="${id}" aria-label="Voir la fiche">${icone("eye")}</button></div>
      ${cheminLigneHTML(e, false)}</div>`;
  c.querySelector(".pb-corps").innerHTML = (e.sertA ? `<div class="fx-sert pb-sert"><span class="fx-sert-t">${echapper(e.sertA)}</span></div>` : "")
    + `<div class="pb-liste objets" data-depot="${id}">${kids.length ? kids.map(k => ligneHTML(k)).join("") : `<div class="vide">Vide</div>`}</div>`;
  c.querySelector(".pb-nom").placeholder = `Ajouter dans ${e.nom}`;
  c.querySelector(".pb-ajout").hidden = reglages.ajout === "menu";
}
// Boîte dans la boîte : la nouvelle est centrée, celles d'avant dépassent juste au-dessus (bandeau de 30 px chacune)
function placerPile() {
  const cartes = [...$("boites").querySelectorAll(".pb:not(.part)")];
  const devant = cartes.at(-1);
  if (!devant) return;
  Object.assign(devant.style, { top: "", height: "" });   // la boîte de devant : centrée par le CSS
  const r = devant.getBoundingClientRect(), haut = r.top - $("boites").getBoundingClientRect().top;
  cartes.slice(0, -1).reverse().forEach((c, i) => {
    const decale = 30 * Math.min(i + 1, 3);
    Object.assign(c.style, { top: haut - decale + "px", height: r.height + decale + "px" });
  });
}
function animerCarte(c, depuis) {
  if (animationsReduites()) return;
  if (animMax()) {
    // Une petite boîte apparaît, son couvercle bascule, le contenu en sort
    c.style.visibility = "hidden";
    const k = document.createElement("div");
    k.className = "pb-carton";
    k.innerHTML = `<svg viewBox="0 0 160 120"><rect class="corps" x="8" y="40" width="144" height="76" rx="4"/><path class="couv" d="M2 26h156v16H2z"/></svg>`;
    $("boites").appendChild(k);
    k.animate([{ transform: "scale(.4) translateY(40px)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 150, easing: "cubic-bezier(.2,.9,.3,1.2)" }).finished
      .then(() => k.querySelector(".couv").animate([{ transform: "none" }, { transform: "rotate(-112deg)" }], { duration: 190, easing: "cubic-bezier(.3,1.4,.5,1)", fill: "forwards" }).finished)
      .then(() => {
        c.style.visibility = "";
        k.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: "forwards" }).finished.then(() => k.remove());
        c.animate([{ transform: "translateY(110px) scale(.55)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 180, easing: "cubic-bezier(.2,.9,.3,1.1)" });
      });
    return;
  }
  const p = c.getBoundingClientRect();
  const de = depuis ? `translate(${depuis.left - p.left}px, ${depuis.top - p.top}px) scale(${depuis.width / p.width}, ${depuis.height / p.height})` : "scale(.92)";
  c.animate([{ transform: de, opacity: depuis ? .6 : 0, transformOrigin: "0 0" }, { transform: "none", opacity: 1, transformOrigin: "0 0" }],
    { duration: 320, easing: "cubic-bezier(.2,.9,.3,1.1)" });
}
function fermerCarte(c, depuis) {
  if (!c) return;
  c.classList.add("part");
  if (animationsReduites()) { c.remove(); return; }
  const p = c.getBoundingClientRect();
  const vers = depuis && !animMax() ? `translate(${depuis.left - p.left}px, ${depuis.top - p.top}px) scale(${depuis.width / p.width}, ${depuis.height / p.height})` : "translateY(110px) scale(.55)";
  c.animate([{ transform: "none", opacity: 1, transformOrigin: "0 0" }, { transform: vers, opacity: .2, transformOrigin: "0 0" }],
    { duration: 210, easing: "cubic-bezier(.5,0,.8,.4)", fill: "forwards" }).finished.then(() => c.remove());
}
function ajouterDansBoite(form) {
  const champ = form.querySelector(".pb-nom"), nom = champ.value.trim(), id = form.closest(".pb")?.dataset.boite;
  if (!nom || !elements.has(id)) return;
  const e = normaliser(nouvelId(), { nom, type: form.dataset.type || "objet", parent: id, historique: [], cree: Date.now() });
  ecrire([e]);
  champ.value = "";
  champ.focus();
  vibrer("succes");
  afficherToast(`Ajouté : ${nom}`, () => effacer([e.id]));
}

// ---------- Onglet Objets : tous les objets, sans les contenants ----------
let onglet = "maison";
const TRIS = { piece: "Pièce", az: "A→Z", recents: "Récents", tags: "Tags" };
const dateActivite = e => Math.max(e.cree || 0, e.historique.at(-1)?.le || 0);   // ajout ou dernier déplacement
const texteCherche = e => simplifier([e.nom, e.sertA, ...e.tags, e.note, cheminTexte(e)].join(" "));
// Mode de la section « Tout » : liste avec l'emplacement, liste compacte, ou escalier
const modeTout = () => onglet === "escalier" ? "escalier" : reglages.vueTout === "compacte" ? "compacte" : "liste";
function afficherObjets(q) {
  const compacte = modeTout() === "compacte";
  $("vue-onglet").classList.toggle("compacte", compacte);
  const tri = TRIS[reglages.triObjets] ? reglages.triObjets : "piece";
  $("onglet-outils").innerHTML = `<div class="seg seg-large">${Object.entries(TRIS).map(([k, n]) => `<button data-tri="${k}" aria-pressed="${k === tri}">${n}</button>`).join("")}</div>`;
  const mots = simplifier(q).split(/\s+/).filter(Boolean);
  const l = [...elements.values()].filter(e => !e.archive && e.type === "objet" && mots.every(m => texteCherche(e).includes(m)));
  let groupes;
  if (tri === "az") groupes = [["", l.sort(triNom)]];
  else if (tri === "recents") groupes = [["", l.sort((a, b) => dateActivite(b) - dateActivite(a))]];
  else {
    const m = new Map(), ajouter = (k, e) => { if (!m.has(k)) m.set(k, []); m.get(k).push(e); };
    const SANS = tri === "tags" ? "Sans tag" : "À ranger · Mobiles";
    if (tri === "tags") l.forEach(e => (e.tags.length ? e.tags : [SANS]).forEach(t => ajouter(t, e)));
    else l.forEach(e => {
      const a = ancetres(e), p = a.find(x => x.type === "piece") || a[0];
      ajouter(p ? cheminComplet(p) : SANS, e);
    });
    // « À ranger · Mobiles » en premier, « Sans tag » en dernier
    groupes = [...m].sort(([a], [b]) => (a === SANS) - (b === SANS) || a.localeCompare(b, "fr", { numeric: true }))
      .map(([k, xs]) => [k, xs.sort(triNom)]);
    if (tri === "piece") groupes.sort(([a], [b]) => (b === SANS) - (a === SANS));
  }
  $("vue-onglet").innerHTML = l.length
    ? groupes.map(([t, xs]) => (t ? `<div class="groupe-titre h4">${echapper(t)}</div>` : "") + xs.map(e => compacte ? ligneHTML(e, false, 0) : ligneHTML(e, true)).join("")).join("")
    : `<p class="vide">${q ? "Rien trouvé" : "Aucun objet"}</p>`;
}

// ---------- Onglet Escalier : l'arbre, décalé selon la profondeur, de tel niveau à tel niveau ----------
const CLE_PLIES = "inv-plies";
const lirePlies = () => { try { return new Set(JSON.parse(localStorage.getItem(CLE_PLIES)) || []); } catch (e) { return new Set(); } };
function plier(id) {
  const s = lirePlies();
  s.has(id) ? s.delete(id) : s.add(id);
  try { localStorage.setItem(CLE_PLIES, JSON.stringify([...s])); } catch (e) { /* rien */ }
}
function afficherEscalier() {
  let de = ORDRE_TYPES.indexOf(reglages.escDe), a = ORDRE_TYPES.indexOf(reglages.escA);
  if (de < 0) de = 0;
  if (a < 0) a = ORDRE_TYPES.length - 1;
  if (a < de) [de, a] = [a, de];
  const options = sel => ORDRE_TYPES.map((t, i) => `<option value="${t}"${i === sel ? " selected" : ""}>${TYPES[t].nom}</option>`).join("");
  $("vue-onglet").classList.remove("compacte");
  $("onglet-outils").innerHTML = `<label class="esc-choix">De<select id="esc-de">${options(de)}</select></label><label class="esc-choix">À<select id="esc-a">${options(a)}</select></label>`;
  const plies = lirePlies(), rang = e => ORDRE_TYPES.indexOf(e.type);
  // Un niveau au-dessus de « De » est sauté (ses enfants remontent), un niveau au-delà de « À » est caché
  const visibles = id => enfants(id).flatMap(k => rang(k) > a ? [] : rang(k) < de ? visibles(k.id) : [k]);
  let html = "";
  const parcourir = (liste, niv) => liste.forEach(e => {
    const kids = visibles(e.id), plie = plies.has(e.id);
    html += `<div class="ligne esc${estContenant(e) ? " contenant" : ""}${e.quantite === 0 ? " epuise" : ""}" data-id="${e.id}" style="padding-left:${4 + niv * 16}px">
      ${kids.length ? `<button class="esc-fleche" data-plier="${e.id}" aria-label="${plie ? "Déplier" : "Replier"}">${icone(plie ? "chevron-right" : "chevron-down")}</button>` : `<span class="esc-fleche"></span>`}
      ${vignette(e)}<span class="l-nom"><span class="l-n">${echapper(e.nom)}</span>${qteHTML(e)}${pastillesHTML(e)}</span></div>`;
    if (kids.length && !plie) parcourir(kids, niv + 1);
  });
  parcourir(visibles(""), 0);
  $("vue-onglet").innerHTML = html || `<p class="vide">Rien à ce niveau</p>`;
}

// Recherche : chaque mot doit se trouver dans le nom, « sert à », les tags, la note ou l'emplacement.
// « #tag » = seulement ce tag. dans = ne chercher que dans cet endroit.
function afficherResultats(q, dans) {
  const tag = q.startsWith("#") ? simplifier(q.slice(1)) : "";
  const mots = simplifier(q).split(/\s+/).filter(Boolean);
  const zone = dans ? new Set(descendants(dans.id)) : null;
  const res = [...elements.values()].filter(e => {
    if (e.archive || (zone && !zone.has(e.id))) return false;
    if (filtre && !aLeStatut(e, filtre)) return false;
    if (!q) return true;
    if (tag) return e.tags.some(t => simplifier(t) === tag);
    const texte = texteCherche(e);
    return mots.every(m => texte.includes(m));
  });
  const debut = e => simplifier(e.nom).startsWith(mots[0] || "") ? 0 : 1;
  res.sort((a, b) => debut(a) - debut(b) || triNom(a, b));
  $("liste").dataset.depot = "";
  $("liste").innerHTML = res.length ? res.slice(0, 300).map(e => ligneHTML(e, true)).join("") : `<p class="vide">Rien trouvé</p>`;
}

// « Plus de détails » (comme Foodix) : texte gris posé sur un trait ; ouvre le bloc .f-plus qui suit
const plusDetailsHTML = ouvert => `<button type="button" class="plus-details" data-action="plus-details" aria-expanded="${ouvert}"><span><span>${ouvert ? "Moins de détails" : "Plus de détails"}</span>${icone("chevron-down")}</span></button>`;
let sensQte = "";   // le chiffre de la quantité « roule » vers le haut ou le bas
// Fiche (v0.10) : pop-up au centre. Haut teinté de la couleur de l'élément (kraft sinon), grande vignette,
// chemin | catégorie sur une ligne, statuts, encadré « sert à » + note, #tags, contenu (rangements en tuiles, objets en 2 colonnes).
const vignetteGrande = e => e.photo
  ? `<button class="fx-vign" data-action="voir-photo" aria-label="Voir la photo"><img src="${e.photo}" alt=""></button>`
  : `<span class="fx-vign vign t-${e.type}${e.couleur ? " coul-" + e.couleur : ""}">${icone(icDe(e))}</span>`;
// Chemin sur une seule ligne : chaque contenant en petite icône (son nom au toucher long / lecteur d'écran),
// seul le plus proche est écrit en entier (coupé si trop long). Lieu principal = maison. Plus de 5 icônes : « … » avant.
function bouts(liste, cliquable) {
  const avant = liste.slice(0, -1), dernier = liste.at(-1), cache = Math.max(0, avant.length - 5);
  const bout = (a, ic) => {
    const maison = a.principal && !a.parent, txt = ic || maison ? icone(maison ? "home" : icDe(a)) : echapper(a.nom);
    const attrs = `${ic || maison ? ` class="fx-ic" title="${echapper(a.nom)}" aria-label="${echapper(a.nom)}"` : ""}`;
    return cliquable ? `<button data-vers="${maison ? "" : a.id}"${attrs}>${txt}</button>` : `<span${attrs}>${txt}</span>`;
  };
  return [...(cache ? [`<span class="fx-plus">…</span>`] : []), ...avant.slice(cache).map(a => bout(a, true)), ...(dernier ? [bout(dernier, false)] : [])]
    .join(`<span class="sep">›</span>`);
}
function cheminLigneHTML(e, cliquable) {
  const anc = ancetres(e);
  const ch = anc.length ? bouts(anc, cliquable) : e.mobile && e.type === "objet" ? "" : `<span>Tout en haut</span>`;
  return `<div class="fx-ligne">${ch ? `<span class="fx-ch">${ch}</span><span class="fx-barre"></span>` : ""}
    <span class="fx-cat">${icone(icDe(e))}${TYPES[e.type].nom}</span></div>`;
}
const tagsHTML = (tags, cliquable) => tags.map(t => cliquable
  ? `<button class="fx-tag" data-tag="${echapper(t)}"><b style="color:${couleurTag(t)}">#</b>${echapper(t)}</button>`
  : `<span class="fx-tag"><b style="color:${couleurTag(t)}">#</b>${echapper(t)}</span>`).join("");
const garantieOk = a => a?.garantie && new Date(a.garantie + "T23:59") >= new Date();
let statutFiche = false;   // bulle « changer le statut » ouverte sur la fiche
function ouvrirFiche(id) {
  const e = elements.get(id);
  if (!e) { fermerVoile(); return; }
  if (voileType !== "fiche" || voileId !== id) statutFiche = false;
  const kids = enfants(id), anc = ancetres(e), cont = estContenant(e);
  const rangements = kids.filter(estContenant), objets = kids.filter(k => !estContenant(k));
  const R = 6, O = 8, reste = Math.max(0, rangements.length - R) + Math.max(0, objets.length - O);
  // Visuels en option (menu ⋯) : rien ne pousse à les créer, on les retire en un geste
  const lieuTop = e.type === "lieu" && !e.parent;
  const vueOk = e.type === "meuble" || !!e.vue;
  const st = [statutDe(e.etat), e.mobile ? statutDe("mobile") : null].filter(Boolean);
  const a = e.achat;
  ouvrirVoile(`
    <div class="fx-tete${e.couleur ? " coul-" + e.couleur : ""}">
      ${vignetteGrande(e)}
      <div class="fx-titre">
        <div class="fx-nom-l"><h2>${echapper(e.nom)}</h2>
          <button class="btn-icone" data-action="modifier" aria-label="Modifier">${icone("pencil")}</button>
          <div class="menu-wrap"><button class="btn-icone" data-action="menu" aria-label="Plus">${icone("dots")}</button>
            <div class="menu" hidden>
              ${cont ? `<button data-action="ajouter-ici">${icone("plus")}Ajouter ici</button>` : ""}
              ${kids.length ? `<button data-action="verifier">${icone("check")}Vérifier le contenu</button>` : ""}
              ${lieuTop ? `<button data-action="plan-dessiner">${icone("polygon")}${planVide(e.plan) ? "Dessiner le plan" : "Modifier le plan"}</button>` : ""}
              ${vueOk ? `<button data-action="vue-modifier">${icone("case")}${e.vue ? "Modifier la vue de face" : "Vue de face"}</button>` : ""}
              ${e.vue ? `<button data-action="vue-retirer">${icone("x")}Retirer la vue de face</button>` : ""}
              <button data-action="sortir" class="danger">${icone("archive")}Sortir de l'inventaire</button>
            </div></div></div>
        ${cheminLigneHTML(e, true)}
        <div class="fx-etats"><button class="fx-st" data-action="statut-fiche" aria-expanded="${statutFiche}" aria-label="Changer le statut">${st.length ? st.map(pastilleHTML).join("") : `<span class="fx-st-vide">+ statut</span>`}</button>
          ${a?.garantie ? `<button class="fx-garantie${garantieOk(a) ? "" : " fini"}" data-action="achat-voir">${icone("shield")}${garantieOk(a) ? "Garantie" : "Garantie finie"}</button>` : ""}
          ${e.quantite != null ? `<span class="fx-qte${e.quantite === 0 ? " epuise" : ""}"><button data-action="qte-moins" aria-label="Moins">${icone("minus")}</button><b class="${sensQte ? "roule-" + sensQte : ""}">×${e.quantite}</b><button data-action="qte-plus" aria-label="Plus">${icone("plus")}</button></span>` : ""}
        </div>
      </div>
    </div>
    ${statutFiche ? `<div class="fx-ancre"><div class="fm-panneau fm-bulle">${listeStatutsHTML(e.etat, e.mobile, "s")}</div></div>` : ""}
    ${e.sertA || e.note ? `<div class="fx-sert">${e.sertA ? `<span class="fx-lb">Sert à</span><span class="fx-sert-t">${echapper(e.sertA)}</span>` : ""}
      ${e.note ? `<span class="fx-note">${echapper(e.note)}</span>` : ""}</div>` : ""}
    ${e.tags.length ? `<div class="fx-tags">${tagsHTML(e.tags, true)}</div>` : ""}
    ${rangements.length ? `<div class="fx-tuiles">${rangements.slice(0, R).map(k => `<button class="fx-tuile${k.couleur ? " coul-" + k.couleur : ""}" data-ouvrir-k="${k.id}">${icone(icDe(k))}<span>${echapper(k.nom)}</span></button>`).join("")}</div>` : ""}
    ${objets.length ? `<div class="fx-objets">${objets.slice(0, O).map(k => `<button class="fx-obj" data-ouvrir-k="${k.id}">${icone(icDe(k))}<span>${echapper(k.nom)}</span>${k.quantite != null ? `<i>×${k.quantite}</i>` : ""}</button>`).join("")}</div>` : ""}
    ${reste ? `<button class="fx-reste" data-action="ouvrir">+ ${reste} autre${reste > 1 ? "s" : ""}</button>` : ""}
    <div class="f-actions">
      ${e.etat === "introuvable" ? `<button class="btn plein" data-action="retrouve">${icone("check")}Retrouvé</button>` : ""}
      <button class="btn${e.etat === "introuvable" ? "" : " plein"}" data-action="deplacer">${icone("transfer")}${e.etat === "aranger" || (!e.parent && e.type === "objet") ? "Ranger" : "Déplacer"}</button>
      ${cont || anc.length ? `<button class="btn" data-action="${cont ? "ouvrir" : "endroit"}">${icone(cont ? "chevron-right" : "map-pin")}${cont ? "Ouvrir" : "Voir l'endroit"}</button>` : ""}
    </div>
    ${a || e.historique.length ? `${plusDetailsHTML(false)}<div class="f-plus" hidden>
      ${achatHTML(a)}
      ${e.historique.length ? `<div class="f-histo"><span class="h4">${icone("history")}Anciens endroits</span>
        ${[...e.historique].reverse().map(h => `<div class="h-ligne"><span>${echapper(h.de || "Tout en haut")}</span><span class="date">${dateCourte(h.le)}</span></div>`).join("")}
      </div>` : ""}</div>` : ""}`, "fiche", id, e.couleur ? "coul-" + e.couleur : "");
  sensQte = "";
  placerBulle();
}

// Bloc « Achat » de la fiche : date, prix, garantie (avec badge), facture
const euros = p => p.toLocaleString("fr-FR", { style: "currency", currency: "EUR" });
const dateIso = s => s ? dateCourte(new Date(s + "T12:00").getTime()) : "";
function achatHTML(a) {
  if (!a) return "";
  const lignes = [];
  if (a.date || a.prix != null) lignes.push(`<span>${[a.date ? "Acheté le " + dateIso(a.date) : "", a.prix != null ? euros(a.prix) : ""].filter(Boolean).join(" · ")}</span>`);
  if (a.garantie) {
    const ok = new Date(a.garantie + "T23:59") >= new Date();
    lignes.push(`<span>Garantie jusqu'au ${dateIso(a.garantie)} <span class="badge ${ok ? "ok" : "fini"}">${ok ? "sous garantie" : "finie"}</span></span>`);
  }
  return `<div class="f-achat">${lignes.join("")}${a.facture ? `<button class="f-facture" data-action="facture">${icone("photo")}Facture</button>` : ""}</div>`;
}
function voirImage(src) {
  const v = document.createElement("div");
  v.className = "visionneuse";
  v.innerHTML = `<img src="${src}" alt="">`;
  v.addEventListener("click", () => v.remove());
  document.body.appendChild(v);
}

// --- Formulaire (ajouter / modifier) ---
let form = null;   // { id?, parent, type, photo }
// Tags : ceux des éléments + ceux créés dans Réglages (couleur choisie, encore sur aucun élément). Les plus utilisés d'abord.
function compteTags() {
  const n = new Map(Object.keys(donnees.tagsCouleurs).map(t => [t, 0]));
  for (const e of elements.values()) if (!e.archive) for (const t of e.tags) n.set(t, (n.get(t) || 0) + 1);
  return n;
}
function tousLesTags() {
  const n = compteTags();
  return [...n.keys()].sort((a, b) => n.get(b) - n.get(a) || a.localeCompare(b, "fr"));
}
// Depuis l'accueil : un lieu va tout en haut, un objet aussi (il tombe dans « À ranger ») ;
// une pièce, un meuble, une boîte… vont dans le lieu principal.
const parentAccueil = type => type === "lieu" || type === "objet" ? "" : lieuPrincipal()?.id || "";
const ouTexte = () => {
  const p = elements.get(form.parent);
  if (!p) return `<span>${form.type === "objet" ? "À ranger" : "Tout en haut"}</span>`;
  return bouts([...ancetres(p), p], false);
};
// « Sert à » : pour les contenants (un objet seul n'en a pas besoin)
const sertVisible = (type, e) => type !== "objet" || !!(e && enfants(e.id).length);
let typeAjout = "";   // type imposé au prochain « ajouter= » (bouton « Ajouter un lieu »)
// Modifier / Ajouter (v0.10) : même allure que la fiche. Enregistrer (disquette) en haut, croix rouge.
// Statut et tags côte à côte : chacun déplie sa liste dans le pop-up (un seul panneau ouvert à la fois).
function ouvrirFormulaire(e, parent, typeImpose) {
  if (e === undefined) { fermerVoile(); return; }   // #modifier= d'un élément disparu
  const neuf = !e;
  const parentEl = elements.get(neuf ? parent : e.parent);
  form = { id: e?.id, parent: neuf ? (parentEl ? parentEl.id : "") : e.parent,
    type: neuf ? (typeImpose || TYPE_PROPOSE[parentEl ? parentEl.type : ""]) : e.type, photo: e?.photo || "",
    etat: e?.etat || "", mobile: !!e?.mobile, facture: e?.achat?.facture || "", couleur: e?.couleur || "", ic: e?.ic || "",
    tags: [...(e?.tags || [])], panneau: "", cherche: "" };
  const a = e?.achat || {};
  // Ajout depuis l'accueil : le type se choisit d'abord, et l'endroit en dépend (voir parentAccueil)
  form.accueil = neuf && !parentEl;
  if (form.accueil) form.parent = parentAccueil(form.type);
  ouvrirVoile(`<form id="form" class="fm" autocomplete="off">
    <div class="fx-tete fm-tete">
      <div class="fm-vign"><button type="button" id="fm-vign" data-panneau="icone" aria-label="Icône et couleur"></button>
        <button type="button" class="fm-coin g" data-action="photo-menu" aria-label="Photo">${icone("camera")}</button>
        <button type="button" class="fm-coin d" data-panneau="icone" aria-label="Icône et couleur">${icone("pencil")}</button></div>
      <div class="fx-titre">
        <div class="fm-nom-l"><input id="f-nom" class="fm-nom" placeholder="Nom" maxlength="80" value="${echapper(e?.nom || "")}" enterkeyhint="done" aria-label="Nom">
          <button type="submit" class="fm-sauver" aria-label="Enregistrer">${icone("disquette")}</button>
          <button type="button" class="btn-icone fm-fermer" data-action="fermer" aria-label="Fermer sans enregistrer">${icone("x")}</button></div>
        <div class="fx-ligne"><span class="fx-ch" id="fm-ou"></span><span class="fx-barre"></span>
          <button type="button" class="fm-type" data-panneau="type"></button></div>
      </div>
    </div>
    <div id="fm-p1"></div>
    <div class="fm-pils"><button type="button" class="fm-pil" id="fm-pil-statut" data-panneau="statut"></button>
      <button type="button" class="fm-pil" id="fm-pil-tags" data-panneau="tags"></button></div>
    <div id="fm-p2"></div>
    <div class="fx-sert fm-sert">
      <div id="fm-sert-bloc"><label class="fx-lb" for="f-sert">Sert à</label>
        <textarea id="f-sert" class="fm-sert-in" rows="1" maxlength="120" placeholder="À quoi il sert…" enterkeyhint="done">${echapper(e?.sertA || "")}</textarea></div>
      <textarea id="f-note" class="fm-note" rows="1" placeholder="Note"${e?.note ? "" : " hidden"}>${echapper(e?.note || "")}</textarea>
      <button type="button" class="fm-ajout-note" data-action="note-ajout"${e?.note ? " hidden" : ""}>${icone("plus")}Ajouter une note</button>
    </div>
    <div class="fm-bas">
      <span class="fm-qte-l">Qté<span class="fx-qte"><button type="button" data-action="fqte-moins" aria-label="Moins">${icone("minus")}</button><input id="f-qte" inputmode="numeric" placeholder="–" value="${e?.quantite ?? ""}" aria-label="Quantité"><button type="button" data-action="fqte-plus" aria-label="Plus">${icone("plus")}</button></span></span>
      <button type="button" class="fm-achat-b" data-action="achat-form">${icone("shield")}<span id="fm-achat-resume"></span></button>
    </div>
    <div id="fm-achat" class="fm-achat"${e?.achat ? "" : " hidden"}>
      <div class="f-grille">
        <label>Acheté le<input id="f-date" type="date" class="champ" value="${a.date || ""}"></label>
        <label>Prix (€)<input id="f-prix" type="text" inputmode="decimal" class="champ" value="${a.prix != null ? String(a.prix).replace(".", ",") : ""}"></label>
        <label>Garantie jusqu'au<input id="f-garantie" type="date" class="champ" value="${a.garantie || ""}"></label>
        <div class="f-ans"><button type="button" class="puce" data-ans="1">+1 an</button><button type="button" class="puce" data-ans="2">+2 ans</button></div>
      </div>
      <div class="photo-zone" id="f-facture"></div>
    </div>
    ${neuf ? `<button type="button" class="fm-autre" data-action="enreg-autre">${icone("plus")}Enregistrer et en ajouter un autre</button>` : ""}
    <input type="file" id="f-fichier" accept="image/*" hidden>
    <input type="file" id="f-fichier-facture" accept="image/*" hidden>
  </form>`, "form", form.id || "", form.couleur ? "coul-" + form.couleur : "");
  majForm(); majFactureForm(); majAchatResume(); ajusterNote();
  form.depart = signatureForm();   // pour savoir, en quittant, s'il y a eu des changements
  if (neuf) $("f-nom").focus();
}
// Redessine ce qui dépend des choix (vignette, type, statut, tags, panneaux) sans toucher aux cases déjà tapées
function majForm(garderPanneau) {   // garderPanneau : choix d'icône ou de couleur, la grille ouverte ne bouge pas
  const f = $("voile").querySelector(".feuille");
  f.className = f.className.replace(/\s*coul-\S+/g, "") + (form.couleur ? " coul-" + form.couleur : "");
  const ic = form.ic ? "i-" + form.ic : TYPES[form.type].ic;
  $("fm-vign").className = "fx-vign" + (form.photo ? "" : ` vign t-${form.type}${form.couleur ? " coul-" + form.couleur : ""}`);
  $("fm-vign").innerHTML = form.photo ? `<img src="${form.photo}" alt="">` : icone(ic);
  $("fm-ou").innerHTML = ouTexte();
  $("voile").querySelector(".fm-type").innerHTML = `${icone(ic)}${TYPES[form.type].nom}${icone("chevron-down")}`;
  majPils();
  $("voile").querySelectorAll("[data-panneau]").forEach(b => b.setAttribute("aria-expanded", b.dataset.panneau === form.panneau));
  $("fm-sert-bloc").hidden = !sertVisible(form.type, elements.get(form.id));
  ajusterNote();
  if (!garderPanneau) majPanneaux();
}
function majPils() {
  const s = statutDe(form.etat), m = form.mobile ? statutDe("mobile") : null;
  $("fm-pil-statut").innerHTML = `<span class="fm-pil-t">${s || m ? [s, m].filter(Boolean).map(x => `<i style="background:${couleurHex(x.couleur)}"></i>${echapper(x.nom)}`).join(" ") : `<span class="vide-p">Statut</span>`}</span>` + icone("chevron-down");
  $("fm-pil-tags").innerHTML = `<span class="fm-pil-t">${form.tags.length ? tagsHTML(form.tags, false) : `<span class="vide-p">Tags</span>`}</span>` + icone("chevron-down");
}
function majPanneaux() {
  const p = form.panneau, haut = ["icone", "type", "photo"].includes(p);
  // Type, photo, statut, tags : petite bulle par-dessus (ne pousse pas la fiche) ; icône + couleur : déplié dedans
  const cl = p && p !== "icone" ? "fm-panneau fm-bulle" : "fm-panneau";
  $("fm-p1").innerHTML = haut ? `<div class="${cl}">${panneauHTML(p)}</div>` : "";
  $("fm-p2").innerHTML = !haut && p ? `<div class="${cl}">${panneauHTML(p)}</div>` : "";
  if (p === "tags") majGrilleTags();
  placerBulle();
}
// Liste des statuts (Modifier : data-fstatut ; fiche : data-sstatut) : un seul parmi Rangé / À ranger / … ; Mobile = interrupteur en plus
function listeStatutsHTML(etat, mobile, p) {
  const m = statutDe("mobile");
  return `<div class="fm-liste">${[{ id: "", nom: "Rangé", couleur: "" }, ...statutsExclusifs()].map(s => `<button type="button" data-${p}statut="${s.id}" aria-pressed="${etat === s.id}"><i style="background:${s.couleur ? couleurHex(s.couleur) : "var(--trait)"}"></i><span>${echapper(s.nom)}</span>${etat === s.id ? icone("check") : ""}</button>`).join("")}
    <div class="fm-sep"></div>
    <button type="button" data-${p}mobile aria-pressed="${mobile}"><i style="background:${couleurHex(m.couleur)}"></i><span>${echapper(m.nom)} <small>en plus</small></span><span class="inter"></span></button></div>`;
}
// Grille des icônes du formulaire : sans celles mises de côté (sauf l'icône actuelle)
const iconeCachee = (k, g) => donnees.iconesCachees.groupes.includes(g) || donnees.iconesCachees.icones.includes(k);
function grillesIconesHTML() {
  const q = simplifier(form.icCherche || "");
  const groupes = form.type === "objet" ? [...ICONES_GROUPES.slice(1), ICONES_GROUPES[0]] : ICONES_GROUPES;
  const html = groupes.map(([g, l]) => {
    // Recherche : les icônes mises de côté sont trouvables aussi (juste pas proposées dans la liste)
    const ics = Object.entries(l).filter(([k, n]) => q ? simplifier(n + " " + g).includes(q) : k === form.ic || !iconeCachee(k, g));
    return ics.length ? `<div class="h4 f-ic-titre">${g}</div><div class="f-ic-grille">${ics.map(([k, n]) => `<button type="button" data-ic="${k}" aria-pressed="${k === form.ic}" aria-label="${n}" title="${n}">${icone("i-" + k)}</button>`).join("")}</div>` : "";
  }).join("");
  // « Celle du type » (sans icône choisie) toujours en tête
  return `<div class="f-ic-grille"><button type="button" data-ic="" aria-pressed="${!form.ic}" aria-label="Celle du type" title="Celle du type">${icone(TYPES[form.type].ic)}</button></div>`
    + (html || `<p class="fm-vide">Aucune icône pour « ${echapper(form.icCherche)} »</p>`);
}
function panneauHTML(p) {
  const coche = on => on ? icone("check") : "";
  if (p === "type") return `<div class="fm-liste">${ORDRE_TYPES.map(t => `<button type="button" data-type="${t}" aria-pressed="${t === form.type}">${icone(TYPES[t].ic)}<span>${TYPES[t].nom}</span>${coche(t === form.type)}</button>`).join("")}</div>`;
  if (p === "photo") return `<div class="fm-deux"><button type="button" class="btn" data-action="photo">${icone("camera")}Changer la photo</button><button type="button" class="btn danger" data-action="retirer-photo">${icone("trash")}Retirer</button></div>`;
  if (p === "icone") return `<div class="f-couleurs">${["", ...COULEURS].map(c => `<button type="button" class="pastel${c ? " coul-" + c : " aucune"}" data-couleur="${c}" aria-pressed="${c === form.couleur}" aria-label="${c || "Sans couleur"}"></button>`).join("")}</div>
    <div class="fm-cherche fm-ic-cherche">${icone("search")}<input id="f-ic-cherche" placeholder="Chercher une icône…" maxlength="30" value="${echapper(form.icCherche || "")}" aria-label="Chercher une icône"></div>
    <div id="fm-ic-grilles">${grillesIconesHTML()}</div>`;
  if (p === "statut") return listeStatutsHTML(form.etat, form.mobile, "f");
  if (p === "tags") return `<div class="fm-tags"><div class="fm-cherche">${icone("search")}<input id="f-tag-cherche" placeholder="Chercher ou créer un tag…" maxlength="40" value="${echapper(form.cherche)}" enterkeyhint="done" aria-label="Tag"></div>
      <div id="fm-tags-grille" class="fm-grille-tags"></div></div>`;
  return "";
}
function majGrilleTags() {
  const q = form.cherche.trim().replace(/^#/, ""), sq = simplifier(q);
  const tous = [...new Set([...form.tags, ...tousLesTags()])];
  const liste = tous.filter(t => !sq || simplifier(t).includes(sq));
  const nouveau = q && !tous.some(t => simplifier(t) === sq);
  $("fm-tags-grille").innerHTML = (nouveau ? `<button type="button" class="fm-tag-creer" data-ftag-creer="${echapper(q)}">${icone("plus")}Créer <b>#${echapper(q)}</b></button>` : "")
    + liste.map(t => `<button type="button" class="fm-tag" data-ftag="${echapper(t)}" aria-pressed="${form.tags.includes(t)}"><b style="color:${couleurTag(t)}">#</b>${echapper(t)}</button>`).join("")
    + (!liste.length && !nouveau ? `<span class="fm-vide">Aucun tag pour l'instant : écris-en un au-dessus.</span>` : "");
}
function basculerTag(t) {
  t = t.trim().replace(/^#/, "").slice(0, 40);
  if (!t) return;
  const deja = form.tags.find(x => simplifier(x) === simplifier(t));
  form.tags = deja ? form.tags.filter(x => x !== deja) : [...form.tags, tousLesTags().find(x => simplifier(x) === simplifier(t)) || t];
  vibrer("tic");
  majPils(); majGrilleTags();
}
function majAchatResume() {
  const d = $("f-date").value, p = $("f-prix").value.trim(), g = $("f-garantie").value;
  const bouts = [d ? dateIso(d) : "", p ? p.replace(".", ",") + " €" : "", g ? "garantie → " + dateIso(g) : ""].filter(Boolean);
  $("fm-achat-resume").textContent = bouts.length ? "Achat · " + bouts.join(" · ") : "+ achat / garantie";
}
// La note grandit avec son texte (jusqu'à ~8 lignes, puis elle défile)
function ajusterNote() {
  [["f-note", 170], ["f-sert", 90]].forEach(([id, max]) => {
    const n = $(id);
    if (!n || n.hidden || n.closest("[hidden]")) return;
    n.style.height = "auto";
    n.style.height = Math.min(n.scrollHeight + 2, max) + "px";
  });
}
function majPhotoForm() { if (form.panneau === "photo") form.panneau = ""; majForm(); }
function majFactureForm() {
  $("f-facture").innerHTML = form.facture
    ? `<img src="${form.facture}" alt=""><button type="button" class="btn" data-action="facture-photo">${icone("camera")}Changer</button><button type="button" class="btn danger" data-action="retirer-facture">${icone("trash")}</button>`
    : `<button type="button" class="btn" data-action="facture-photo">${icone("camera")}Photo de la facture</button>`;
}
function enregistrerFormulaire(autre) {
  const nom = $("f-nom").value.trim();
  if (!nom) { $("f-nom").focus(); $("f-nom").classList.add("manque"); return; }
  const base = form.id ? elements.get(form.id) : { id: nouvelId(), parent: form.parent, historique: [], cree: Date.now() };
  if (!base) { retour(); return; }
  // Objet tapé sans endroit (ni mobile) : il tombe tout seul dans « À ranger »
  let etat = form.etat;
  if (!form.id && !base.parent && form.type === "objet" && !form.mobile && !etat) etat = "aranger";
  const q = $("f-qte").value.trim();
  const achat = normaliserAchat({ date: $("f-date").value, garantie: $("f-garantie").value, prix: $("f-prix").value.replace(",", ".").trim() || null, facture: form.facture });
  ecrire([normaliser(base.id, { ...base, nom, type: form.type, note: $("f-note").value.trim(), sertA: $("fm-sert-bloc").hidden ? "" : $("f-sert").value, tags: form.tags, photo: form.photo,
    etat, mobile: form.mobile, quantite: q === "" ? null : q, achat, couleur: form.couleur, ic: form.ic })]);
  vibrer("succes"); feterCoche();
  if (autre) {   // saisie à la chaîne : même endroit, même type
    afficherToast(`Ajouté : ${nom}`, null);
    ouvrirFormulaire(null, form.accueil ? "" : form.parent, form.type);
  } else { form.lacher = true; retour(); }
}
// Quitter Modifier (toucher à côté, retour, croix) avec des changements : on demande avant de les perdre
const signatureForm = () => JSON.stringify([$("f-nom").value, $("f-sert").value, $("f-note").value, $("f-qte").value, $("f-date").value, $("f-prix").value,
  $("f-garantie").value, form.type, form.parent, form.photo.length, form.facture.length, form.etat, form.mobile, form.couleur, form.ic, form.tags]);
function demanderQuitter() {
  const d = document.createElement("div");
  d.className = "confirme";
  d.innerHTML = `<div class="confirme-boite" role="alertdialog" aria-label="Enregistrer les modifications ?"><b>Enregistrer les modifications ?</b>
    <div class="confirme-btns"><button class="btn" data-quitter="non">Ne pas enregistrer</button><button class="btn plein" data-quitter="oui">${icone("disquette")}Enregistrer</button></div>
    <button class="confirme-rester" data-quitter="rester">Continuer à modifier</button></div>`;
  $("voile").appendChild(d);
  vibrer("tic");
}

// Photo réduite (≈ 480 px, < 60 Ko) : juste pour reconnaître l'objet, et léger à synchroniser
async function reduirePhoto(fichier, taille0 = 480, limite = 80000) {
  const bmp = await createImageBitmap(fichier, { imageOrientation: "from-image" });
  let taille = taille0, qualite = 0.7, resultat = "";
  for (let essai = 0; essai < 6; essai++) {
    const r = Math.min(1, taille / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.round(bmp.width * r); c.height = Math.round(bmp.height * r);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    resultat = c.toDataURL("image/jpeg", qualite);
    if (resultat.length < limite) break;
    taille *= 0.8; qualite = Math.max(0.5, qualite - 0.06);
  }
  bmp.close?.();
  return resultat;
}

// --- Déplacer : choisir la destination ---
const CLE_RECENTS = "inv-recents";
const lireRecents = () => { try { return JSON.parse(localStorage.getItem(CLE_RECENTS)) || []; } catch (e) { return []; } };
function noterRecent(id) {
  try { localStorage.setItem(CLE_RECENTS, JSON.stringify([id, ...lireRecents().filter(x => x !== id)].slice(0, 6))); } catch (e) { /* rien */ }
}
function ouvrirDeplacer(id) {
  const e = elements.get(id);
  if (!e) { fermerVoile(); return; }
  ouvrirVoile(`<div class="f-tete"><h2>Déplacer « ${echapper(e.nom)} »</h2>
      <button class="btn-icone" data-action="fermer" aria-label="Fermer">${icone("x")}</button></div>
    <div class="recherche">${icone("search")}<input id="d-cherche" type="search" placeholder="Chercher un endroit"></div>
    <div id="d-liste" class="d-liste"></div>`, "deplacer", id);
  $("d-cherche").addEventListener("input", () => remplirDeplacer(e));
  remplirDeplacer(e);
}
function remplirDeplacer(e) {
  const interdits = new Set([e.id, ...descendants(e.id)]);
  const q = simplifier($("d-cherche").value);
  const ligne = (x, prof) => `<button class="d-ligne${x && x.id === e.parent || !x && !e.parent ? " ici" : ""}" data-dest="${x ? x.id : ""}" style="padding-left:${6 + prof * 14}px">
      ${icone(x ? icDe(x) : "home")}<span class="d-txt"><span class="d-nom">${x ? echapper(x.nom) : "Tout en haut"}</span>
      ${prof < 0 && x ? `<span class="d-ch">${echapper(cheminTexte(x) || "Tout en haut")}</span>` : ""}</span>
      ${x && x.id === e.parent || !x && !e.parent ? `<span class="ici-txt">ici</span>` : ""}</button>`;
  let html = "";
  if (q) {
    const mots = q.split(/\s+/);
    const res = [...elements.values()].filter(x => !x.archive && !interdits.has(x.id) && mots.every(m => simplifier(x.nom + " " + cheminTexte(x)).includes(m))).sort(triNom);
    html = res.slice(0, 200).map(x => ligne(x, -1)).join("") || `<p class="vide">Rien trouvé</p>`;
  } else {
    const rec = lireRecents().map(i => elements.get(i)).filter(x => x && !interdits.has(x.id) && x.id !== e.parent);
    if (rec.length) html += `<div class="d-sect h4">Récents</div>` + rec.map(x => ligne(x, -1)).join("") + `<div class="d-sect h4">Tout</div>`;
    // Arbre des contenants (les objets ne s'y montrent pas, sinon la liste serait trop longue : la recherche les trouve)
    html += ligne(null, 0);
    const parcourir = (pid, prof) => enfants(pid).forEach(x => {
      if (interdits.has(x.id) || !estContenant(x)) return;
      html += ligne(x, prof); parcourir(x.id, prof + 1);
    });
    parcourir("", 1);
  }
  $("d-liste").innerHTML = html;
}

// --- Réglages : écran dessiné par reglages-communs.js (même ordre dans toutes mes applis) ---
let texteCompte = "";
ReglagesCommuns.init({
  appli: NOM_APPLI, nom: "Inventaire", version: VERSION,
  classes: { titre: "sect", groupe: "groupe", ligne: "reg", valeur: "val", segments: "seg", boutons: "deux", bouton: "btn", liste: "reg-select",
    panneau: "fenetre-c", tete: "fhd", teteTitre: "titre", retour: "btn-icone" },
  classeEcran: "modale",
  icone: nom => nom === "chevron" ? icone("chevron-right") : "",
  theme: { lire: () => reglages.theme, changer: v => { changerReglage("theme", v); window.appliquerTheme(v); } },
  notes: () => { if (peutEcrire()) NotesIdees.ouvrir(donnees.idees, texte => { donnees.idees = texte; sauverDonnees(); }); },
  excel: { exporter: exporterExcel, importer: () => $("fichier-import").click() },
  compte: { info: () => texteCompte, synchro: $("bloc-synchro"), deconnecter: MODE_DEMO ? null : () => signOut(auth).then(() => location.reload()) },
  reinit: { cles: [CLE_REGLAGES] },
  pret: () => MODE_DEMO || !!uid,
  apres: majSynchro
});
const regl = (cle, defaut, apres = () => {}) => ({ lire: () => reglages[cle] ?? defaut, changer: v => { changerReglage(cle, v); apres(v); } });
function afficherReglages() {
  if ($("reglages-communs").contains(document.activeElement)) return;   // pas pendant une saisie
  const lieux = enfants("").filter(e => e.type === "lieu");
  ReglagesCommuns.dessiner($("reglages-communs"), {
    avant: [
      { titre: "Accueil", lignes: [
        // Synchronisé (c'est une donnée du lieu) : son plan est sur l'accueil
        { nom: "Lieu principal", liste: [["", "Aucun"], ...lieux.map(e => [e.id, e.nom])], lire: () => lieuPrincipal()?.id || "",
          changer: id => { ecrire([...elements.values()].filter(x => x.principal !== (x.id === id)).map(x => ({ ...x, principal: x.id === id }))); vibrer("succes"); } },
        { nom: "Ouvrir sur", choix: [["accueil", "Accueil"], ["recherche", "Recherche"]], ...regl("ouverture", "accueil") },
        { nom: "Colonnes", choix: [["1", "1"], ["2", "2"]], ...regl("colonnes", "2", v => { document.documentElement.dataset.cols = v; }) },
        { nom: "Ajouter", choix: [["facile", "Barre en bas"], ["menu", "Menu ⋯"]], ...regl("ajout", "facile") },
        { nom: "Glisser le menu", choix: [["bord", "Bord"], ["partout", "Partout"], ["non", "Non"]], ...regl("glisserMenu", "bord") }
      ] },
      { titre: "Recherche", lignes: [
        { nom: "Emplacement", choix: [["complet", "Complet"], ["court", "Court"]], ...regl("chemin", "complet") }
      ] },
      { titre: "Rangement", lignes: [
        { nom: "Statuts et tags", ouvrir: () => naviguer("etiquettes") },
        { nom: "Icônes", ouvrir: () => naviguer("icones") },
        { nom: "Archive", ouvrir: () => naviguer("archive") }
      ] }
    ],
    affichage: [
      { nom: "Animations", choix: [["simples", "Simples"], ["completes", "Complètes"], ["max", "Max"]],
        ...regl("animations", "completes", v => { document.documentElement.dataset.anim = v; }) },
      navigator.vibrate ? { nom: "Vibration", interrupteur: true, ...regl("vibrations", true, () => vibrer("succes")) } : null
    ]
  });
}
// --- Réglages › Icônes : mettre de côté des groupes entiers (interrupteur) ou une icône (la toucher) ---
// Synchronisé (donnees.iconesCachees) et gardé dans l'Excel. Une icône déjà utilisée reste affichée sur ses éléments.
function afficherIconesReglage() {
  const c = donnees.iconesCachees;
  $("icones-corps").innerHTML = ICONES_GROUPES.map(([g, l]) => {
    const on = !c.groupes.includes(g), cles = Object.keys(l), vis = cles.filter(k => !c.icones.includes(k)).length;
    return `<div class="icr-groupe">
      <button class="icr-tete" data-icr-groupe="${echapper(g)}" aria-pressed="${on}"><span>${g}</span><span class="nb">${on ? `${vis}/${cles.length}` : ""}</span><span class="inter"></span></button>
      ${on ? `<div class="f-ic-grille icr-grille">${Object.entries(l).map(([k, n]) => `<button data-icr="${k}" aria-pressed="${!c.icones.includes(k)}" aria-label="${n}" title="${n}">${icone("i-" + k)}</button>`).join("")}</div>` : ""}
    </div>`;
  }).join("");
}
function basculerIconeReglage(sorte, val) {
  if (!peutEcrire()) return;
  const c = donnees.iconesCachees, liste = sorte === "groupe" ? c.groupes : c.icones;
  const i = liste.indexOf(val);
  i >= 0 ? liste.splice(i, 1) : liste.push(val);
  sauverDonnees(); vibrer("tic");
  afficherIconesReglage();
}

// ---------- Je garde ? (questionnaire, rien n'est enregistré) ----------
// Chaque réponse = [libellé, points, raison]. Points > 0 poussent à garder, < 0 à s'en séparer.
// Raccourcis : obligation → Garder ; cassé + pas sentimental → Jeter ; Revente posée seulement si on penche vers « s'en séparer ».
const GQ = [
  { id: "oblig", q: "Tu dois le garder (papier officiel, garantie, objet prêté) ?", rep: [["Oui", 0, ""], ["Non", 0, ""]] },
  { id: "etat", q: "Il marche, il est en bon état ?", rep: [["Oui", 0, ""], ["Réparable", -1, "Il faut le réparer"], ["Cassé ou abîmé", -2, "Cassé ou abîmé"]] },
  { id: "usage", q: "Quand t'en es-tu servi pour la dernière fois ?", rep: [["Ce mois-ci", 3, "Servi ce mois-ci"], ["Cette année", 1, "Servi cette année"], ["Plus d'un an", -2, "Pas servi depuis plus d'un an"], ["Jamais", -3, "Jamais servi"]] },
  { id: "projet", q: "Tu as un usage précis prévu dans les 6 prochains mois ?", rep: [["Oui", 2, "Un usage est prévu"], ["Non", -1, "Aucun usage prévu"]] },
  { id: "rachat", q: "Si tu le perdais aujourd'hui, tu le rachèterais ?", rep: [["Oui", 3, "Tu le rachèterais"], ["Pas sûr", 0, ""], ["Non", -3, "Tu ne le rachèterais pas"]] },
  { id: "aime", q: "Il te plaît quand tu le vois ou l'utilises ?", rep: [["Oui", 2, "Il te plaît"], ["Bof", -1, "Il ne te plaît qu'à moitié"], ["Non", -2, "Il ne te plaît pas"]] },
  { id: "senti", q: "Il te rappelle une personne ou un moment important ?", rep: [["Oui", 3, "Valeur sentimentale"], ["Un peu", 1, "Un peu de valeur sentimentale"], ["Non", 0, ""]] },
  { id: "doublon", q: "Tu as un autre objet qui fait la même chose ?", rep: [["Oui", -2, "Tu en as un autre qui fait pareil"], ["Non", 0, ""]] },
  { id: "vingt", q: "Le racheter coûterait moins de 20 € et moins de 20 min ?", rep: [["Oui", -1, "Facile à racheter si besoin"], ["Non", 1, "Difficile à racheter"]] },
  { id: "place", q: "Il prend une place qui te manque pour autre chose ?", rep: [["Oui", -2, "Il prend une place utile"], ["Non", 0, ""]] },
  { id: "entretien", q: "Il te demande du ménage, de l'entretien ou du rangement pénible ?", rep: [["Oui", -1, "Il demande de l'entretien"], ["Non", 0, ""]] },
  { id: "revente", q: "Il vaut plus de ~30 € d'occasion ?", rep: [["Oui", 0, "Il se revend bien"], ["Non", 0, ""]] },
];
const GQ_VERDICTS = {
  garder: { nom: "Garder", couleur: "vert", phrase: "Il a sa place chez toi." },
  reparer: { nom: "Réparer", couleur: "bleu", phrase: "À garder, une fois réparé." },
  doute: { nom: "Boîte à doute", couleur: "ambre", phrase: "Range-le hors de vue 3 mois : s'il ne t'a pas manqué, donne-le." },
  vendre: { nom: "Vendre", couleur: "violet", phrase: "Il peut rapporter un peu." },
  donner: { nom: "Donner", couleur: "turquoise", phrase: "Il servira mieux à quelqu'un d'autre." },
  jeter: { nom: "Jeter", couleur: "rouge", phrase: "Recyclerie ou déchetterie si possible." },
};
const gq = { etape: 0, rep: {}, pile: [] };   // pile = questions déjà posées (pour revenir en arrière)
const gqRep = id => { const q = GQ.find(x => x.id === id), i = gq.rep[id]; return i == null ? null : q.rep[i]; };
const gqScore = () => GQ.reduce((s, q) => s + (gqRep(q.id)?.[1] || 0), 0);
// Verdict final, ou null s'il reste une question à poser (gq.etape est alors avancé jusqu'à elle)
function gqSuite() {
  const r = id => gq.rep[id];
  if (r("oblig") === 0) return "garder";
  if (r("etat") === 2 && r("senti") === 2) return "jeter";
  while (gq.etape < GQ.length && gq.rep[GQ[gq.etape].id] != null) gq.etape++;
  const s = gqScore();
  if (gq.etape < GQ.length && !(GQ[gq.etape].id === "revente" && (s >= 0 || r("etat") === 2))) return null;
  if (s >= 3) return r("etat") === 1 ? "reparer" : "garder";
  if (s >= 0) return "doute";
  if (r("etat") === 2) return "jeter";
  return r("revente") === 0 ? "vendre" : "donner";
}
function afficherGarder() {
  const v = gqSuite(), haut = `<div class="fhd gq-tete">
    ${gq.pile.length ? `<button class="retour" data-gq="prec">‹ Précédente</button>` : `<span></span>`}
    <button class="gq-x" data-aller="accueil" aria-label="Fermer">${icone("x")}</button></div>`;
  if (!v) {
    const q = GQ[gq.etape];
    $("garder-corps").innerHTML = `${haut}
      <div class="gq-barre"><i style="width:${Math.round(gq.etape / GQ.length * 100)}%"></i></div>
      <h2 class="gq-q">${q.q}</h2>
      <div class="gq-reps">${q.rep.map(([l], i) => `<button class="gq-rep" data-gq-rep="${i}" aria-pressed="${gq.marque === i}">${l}</button>`).join("")}</div>`;
    return;
  }
  const d = GQ_VERDICTS[v], c = PALETTE[d.couleur];
  // Raisons : les réponses qui ont le plus pesé dans le sens du verdict
  const sens = ["garder", "reparer", "doute"].includes(v) ? 1 : -1;
  let raisons = GQ.map(q => gqRep(q.id)).filter(x => x && x[2] && (v === "doute" || Math.sign(x[1]) === sens || (x[1] === 0 && sens < 0)))
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 3).map(x => x[2]);
  if (gq.rep.oblig === 0) raisons = ["Tu dois le garder"];
  else if (v === "jeter" && gq.rep.etat === 2) raisons = ["Cassé ou abîmé", ...raisons.filter(x => x !== "Cassé ou abîmé")].slice(0, 3);
  else if (v === "vendre") raisons = ["Il se revend bien", ...raisons.filter(x => x !== "Il se revend bien")].slice(0, 3);
  $("garder-corps").innerHTML = `${haut}
    <div class="gq-verdict" style="--gq:${c}"><b>${d.nom}</b><span>${d.phrase}</span></div>
    ${raisons.length ? `<ul class="gq-raisons">${raisons.map(x => `<li>${x}</li>`).join("")}</ul>` : ""}
    <button class="btn plein gq-encore" data-gq="recommencer">${icone("rotate")}Recommencer</button>`;
}
function gqRepondre(i) {
  const q = GQ[gq.etape];
  gq.rep[q.id] = i; gq.pile.push(gq.etape); gq.etape++; gq.marque = null;
  // Les réponses d'après une question changée sont effacées : elles ont pu être sautées ou mener ailleurs
  GQ.slice(gq.etape).forEach(x => delete gq.rep[x.id]);
  vibrer(gqSuite() ? "succes" : "tic");
  afficherGarder();
}
function gqPrecedente() {
  if (!gq.pile.length) return false;
  gq.etape = gq.pile.pop(); gq.marque = gq.rep[GQ[gq.etape].id];   // réponse d’avant surlignée
  GQ.slice(gq.etape).forEach(x => delete gq.rep[x.id]);
  afficherGarder();
  return true;
}

// --- Réglages › Statuts et tags (v0.10) ---
// Cases en 2 colonnes. Toucher une case = la déplier (nom + couleur). « ⋯ » = Voir / Ajouter à plusieurs / Supprimer.
// « Ajouter à plusieurs » = liste à cocher dans le même écran. Clé d'une case : "s:<id statut>" ou "t:<tag>".
const etiq = { ouvert: "", menu: "", multi: "", cherche: "", coches: new Set() };
const cleEtiq = k => ({ sorte: k[0], val: k.slice(2) });
const cleTri = t => simplifier(t).replace(/^[^a-z0-9]+/, "");   // trier sans tenir compte d'un emoji au début
function compteStatuts() {
  const n = new Map(donnees.statuts.map(s => [s.id, 0]));
  for (const e of elements.values()) if (!e.archive) {
    if (n.has(e.etat)) n.set(e.etat, n.get(e.etat) + 1);
    if (e.mobile) n.set("mobile", n.get("mobile") + 1);
  }
  return n;
}
function afficherEtiquettes() {
  const zone = $("etiq-corps");
  if (etiq.multi) { zone.innerHTML = multiHTML(); majMulti(); return; }
  const ns = compteStatuts(), nt = compteTags();
  const cellule = (k, nom, coul, n) => {
    const { sorte, val } = cleEtiq(k), fixe = sorte === "s" && STATUTS_FIXES.includes(val);
    return `<div class="cel${etiq.ouvert === k ? " ouv" : ""}" data-etiq="${echapper(k)}">
      <span class="nm">${sorte === "t" ? `<b style="color:${coul}">#</b>${echapper(nom)}` : `<span style="color:${coul}">${echapper(nom)}</span>`}</span>
      <span class="nb">${n}</span>
      <button class="pts" data-etiq-menu="${echapper(k)}" aria-label="Plus">${icone("dots")}</button>
      ${etiq.menu === k ? `<div class="menu-p">
        <button data-etiq-voir="${echapper(k)}"${n ? "" : " disabled"}>${icone("eye")}Voir ${n > 1 ? `les ${n}` : n ? "l'élément" : "(aucun)"}</button>
        <button data-etiq-multi="${echapper(k)}">${icone("plus")}Ajouter à plusieurs…</button>
        ${fixe ? "" : `<div class="sep-m"></div><button class="danger" data-etiq-suppr="${echapper(k)}">${icone("trash")}Supprimer</button>`}
      </div>` : ""}
    </div>${etiq.ouvert === k ? editeurEtiqHTML(k, nom, sorte === "t" ? donnees.tagsCouleurs[val] : statutDe(val).couleur) : ""}`;
  };
  zone.innerHTML = `<div class="sect">Statuts</div>
    <div class="r2">${donnees.statuts.map(s => cellule("s:" + s.id, s.nom, couleurHex(s.couleur), ns.get(s.id) || 0)).join("")}
      <button class="cel ajout" data-etiq-nouveau="s">${icone("plus")}Statut</button></div>
    <div class="sect">Tags</div>
    <div class="r2">${tousLesTags().sort((a, b) => cleTri(a).localeCompare(cleTri(b), "fr")).map(t => cellule("t:" + t, t, couleurTag(t), nt.get(t) || 0)).join("")}
      <button class="cel ajout" data-etiq-nouveau="t">${icone("plus")}Tag</button></div>`;
}
function editeurEtiqHTML(k, nom, coul) {
  return `<div class="deplie">
    <input id="etiq-nom" class="champ" value="${echapper(nom)}" maxlength="${k[0] === "t" ? 40 : 30}" enterkeyhint="done" aria-label="Nom">
    <div class="pal24">${Object.entries(PALETTE).map(([c, hex]) => `<button data-etiq-coul="${c}" style="background:${hex}" aria-pressed="${c === coul}" aria-label="${c}"></button>`).join("")}</div>
  </div>`;
}
// Renommer : statut = son nom ; tag = remplacé sur tous les éléments (s'il existe déjà, les deux sont fusionnés)
function renommerEtiq(k, nouveau) {
  const { sorte, val } = cleEtiq(k);
  nouveau = nouveau.trim().replace(sorte === "t" ? /^#+/ : /^$/, "").trim();
  if (!nouveau || nouveau === (sorte === "t" ? val : statutDe(val)?.nom)) return;
  if (!peutEcrire()) return;
  if (sorte === "s") {
    donnees.statuts = donnees.statuts.map(s => s.id === val ? { ...s, nom: nouveau.slice(0, 30) } : s);
    sauverDonnees(); rafraichir(); afficherEtiquettes();
    return;
  }
  const existant = tousLesTags().find(t => t !== val && simplifier(t) === simplifier(nouveau)) || nouveau.slice(0, 40);
  const maj = [...elements.values()].filter(e => e.tags.includes(val)).map(e => ({ ...e, tags: [...new Set(e.tags.map(t => t === val ? existant : t))] }));
  const coul = donnees.tagsCouleurs[val];
  delete donnees.tagsCouleurs[val];
  if (coul && !donnees.tagsCouleurs[existant]) donnees.tagsCouleurs[existant] = coul;
  etiq.ouvert = "t:" + existant;
  sauverDonnees();
  if (maj.length) ecrire(maj); else rafraichir();
  afficherEtiquettes();
}
function supprimerEtiq(k) {
  if (!peutEcrire()) return;
  const { sorte, val } = cleEtiq(k);
  const avantDonnees = JSON.parse(JSON.stringify({ statuts: donnees.statuts, tagsCouleurs: donnees.tagsCouleurs }));
  const touches = [...elements.values()].filter(e => sorte === "t" ? e.tags.includes(val) : e.etat === val);
  const libelle = sorte === "t" ? "#" + val : "« " + (statutDe(val)?.nom || "") + " »";
  if (sorte === "t") delete donnees.tagsCouleurs[val];
  else donnees.statuts = donnees.statuts.filter(s => s.id !== val);
  etiq.menu = etiq.ouvert = "";
  sauverDonnees();
  ecrire(touches.map(e => sorte === "t" ? { ...e, tags: e.tags.filter(t => t !== val) } : { ...e, etat: "" }));
  afficherToast(`${libelle} supprimé`, () => {
    Object.assign(donnees, avantDonnees); sauverDonnees(); ecrire(touches);
  });
}
function nouvelleEtiq(sorte) {
  if (!peutEcrire()) return;
  const libres = Object.keys(PALETTE);
  const coul = libres[(sorte === "t" ? Object.keys(donnees.tagsCouleurs).length : donnees.statuts.length) * 7 % libres.length];
  if (sorte === "s") {
    const id = nouvelId();
    donnees.statuts = [...donnees.statuts.filter(s => s.id !== "mobile"), { id, nom: "Nouveau statut", couleur: coul }, ...donnees.statuts.filter(s => s.id === "mobile")];
    etiq.ouvert = "s:" + id;
  } else {
    let n = 1;
    while (tousLesTags().some(t => simplifier(t) === "nouveau tag" + (n > 1 ? " " + n : ""))) n++;
    const t = "nouveau tag" + (n > 1 ? " " + n : "");
    donnees.tagsCouleurs[t] = coul;
    etiq.ouvert = "t:" + t;
  }
  etiq.menu = "";
  sauverDonnees();
  afficherEtiquettes();
  const champ = $("etiq-nom");
  champ?.focus(); champ?.select();
}
// « Ajouter à plusieurs » : liste à cocher (ceux qui l'ont déjà sont cochés et grisés)
function multiHTML() {
  const { sorte, val } = cleEtiq(etiq.multi);
  const nom = sorte === "t" ? `<b style="color:${couleurTag(val)}">#</b>${echapper(val)}` : echapper(statutDe(val)?.nom || "");
  return `<p class="multi-titre">Ajouter ${nom} à…</p>
    <div class="recherche"><svg class="ic"><use href="${PLANCHE}search"></use></svg><input id="multi-cherche" type="search" placeholder="Chercher un objet, une pièce…" value="${echapper(etiq.cherche)}" aria-label="Chercher"></div>
    <div id="multi-liste" class="multi-liste"></div>
    <button class="btn plein multi-ok" data-multi-ok disabled></button>`;
}
const aDeja = (e, k) => { const { sorte, val } = cleEtiq(k); return sorte === "t" ? e.tags.includes(val) : aLeStatut(e, val); };
function majMulti() {
  const mots = simplifier(etiq.cherche).split(/\s+/).filter(Boolean);
  const res = [...elements.values()].filter(e => !e.archive && mots.every(m => simplifier(e.nom + " " + cheminTexte(e)).includes(m)))
    .sort((a, b) => (aDeja(a, etiq.multi) - aDeja(b, etiq.multi)) || triNom(a, b));
  $("multi-liste").innerHTML = res.slice(0, 200).map(e => {
    const deja = aDeja(e, etiq.multi), on = deja || etiq.coches.has(e.id);
    return `<button class="multi-l${deja ? " deja" : ""}" data-multi-coche="${e.id}"${deja ? " disabled" : ""}>
      <span class="case${on ? " on" : ""}">${on ? icone("check") : ""}</span>${icone(icDe(e))}
      <span class="tx"><span>${echapper(e.nom)}</span><small>${deja ? "l'a déjà" : echapper(cheminTexte(e) || "Tout en haut")}</small></span></button>`;
  }).join("") || `<p class="vide">Rien trouvé</p>`;
  const n = etiq.coches.size;
  $("etiq-corps").querySelector(".multi-ok").disabled = !n;
  $("etiq-corps").querySelector(".multi-ok").textContent = n ? `Ajouter à ${n} élément${n > 1 ? "s" : ""}` : "Coche des éléments";
}
function finirMulti() {
  const { sorte, val } = cleEtiq(etiq.multi);
  const avant = [...etiq.coches].map(id => elements.get(id)).filter(Boolean);
  ecrire(avant.map(e => sorte === "t" ? { ...e, tags: [...e.tags, val] }
    : val === "mobile" ? { ...e, mobile: true, etat: e.etat === "aranger" ? "" : e.etat }
    : { ...e, etat: val, mobile: val === "aranger" ? false : e.mobile }));
  vibrer("succes");
  afficherToast(`Ajouté à ${avant.length} élément${avant.length > 1 ? "s" : ""}`, () => ecrire(avant));
  etiq.multi = ""; etiq.coches.clear(); etiq.cherche = "";
  afficherEtiquettes();
}

// ---------- 6. Actions ----------

// Vibrations (réglage par appareil) : petites, différentes selon le moment
const VIBRATIONS = { tic: 6, ouvre: 10, prise: 14, depot: [12, 40, 18], succes: [8, 50, 14] };
function vibrer(type) { if (reglages.vibrations !== false) navigator.vibrate?.(VIBRATIONS[type] || 8); }

// Petites récompenses : coche qui se dessine, éclat de confettis
function feterCoche() {
  if (animationsReduites()) return;
  const d = document.createElement("div");
  d.className = "recompense";
  d.innerHTML = `<svg viewBox="0 0 52 52"><circle cx="26" cy="26" r="23"/><path d="M15 27l7 7 15-16"/></svg>`;
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 900);
}
function eclat() {
  if (animationsReduites()) return;
  const d = document.createElement("div");
  d.className = "eclat";
  d.innerHTML = Array.from({ length: 14 }, (_, i) => {
    const a = i / 14 * Math.PI * 2, r = 70 + (i % 3) * 22;
    return `<i style="--dx:${Math.cos(a) * r}px;--dy:${Math.sin(a) * r}px;--c:${["#E9A72E", "#DD5F45", "#3F9A5A", "#3F7FD9", "#A9784A", "#DB5E93"][i % 6]}"></i>`;
  }).join("");
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 900);
}

let minuteurToast = null, actionAnnuler = null;
function afficherToast(texte, annuler) {
  $("toast-texte").textContent = texte;
  $("toast-annuler").hidden = !annuler;
  actionAnnuler = annuler;
  $("toast").hidden = false;
  clearTimeout(minuteurToast);
  minuteurToast = setTimeout(() => { $("toast").hidden = true; actionAnnuler = null; }, 5000);
}
$("toast-annuler").addEventListener("click", () => { if (actionAnnuler) actionAnnuler(); $("toast").hidden = true; });

function deplacer(id, versId) {
  const e = elements.get(id);
  if (!e || e.parent === versId || versId === id || descendants(id).includes(versId)) return;
  const avant = { parent: e.parent, historique: e.historique, etat: e.etat, ordre: e.ordre };
  const dest = elements.get(versId);
  // Rangé quelque part = plus « à ranger » ni « introuvable »
  ecrire([{ ...e, parent: versId, ordre: null, etat: versId && STATUTS_FIXES.includes(e.etat) ? "" : e.etat, historique: [...e.historique, { de: cheminTexte(e), le: Date.now() }].slice(-MAX_HISTO) }]);
  if (versId) noterRecent(versId);
  afficherToast(`${e.nom} → ${dest ? dest.nom : "Tout en haut"}`, () => {
    const now = elements.get(id);
    if (now) ecrire([{ ...now, ...avant }]);
  });
}

function supprimer(id) {
  const e = elements.get(id);
  if (!e) return;
  const ids = [id, ...descendants(id)];
  const copies = ids.map(i => elements.get(i));
  retour();
  effacer(ids);
  afficherToast(ids.length > 1 ? `${e.nom} et son contenu supprimés` : `${e.nom} supprimé`, () => ecrire(copies));
}

// --- Voir l'endroit : pop-up qui zoome du plan entier vers la pièce, allume le meuble,
// puis montre sa vue de face avec la case (et l'objet) allumés. Toucher = sauter l'animation. ---
let animEndroit = 0;
const boxTexte = b => `${b.x} ${b.y} ${b.w} ${b.h}`;
const animationsReduites = () => document.documentElement.dataset.anim === "simples" || matchMedia("(prefers-reduced-motion: reduce)").matches;
function ouvrirEndroit(id) {
  const e = elements.get(id);
  if (!e) { fermerVoile(); return; }
  const anc = ancetres(e), chaine = [e, ...[...anc].reverse()], lieu = anc[0] || e;
  const plan = planVide(lieu.plan) ? null : lieu.plan;
  const iM = chaine.findIndex(x => x.vue), meuble = iM > 0 ? chaine[iM] : null;
  let b0 = null, b1 = null, svg = "";
  if (plan) {
    const c = cadrage(plan, chaine.map(x => x.id)), rot = lireRotation(lieu.id), ctr = centrePlan(plan);
    b0 = boiteTournee(cadrage(plan, []).box, rot, ctr); b1 = boiteTournee(c.box, rot, ctr);
    svg = svgVue(plan, { rot, W: 340, H: 200 }, b0, c.focus);
  }
  ouvrirVoile(`<div class="f-tete"><h2>${echapper(e.nom)}</h2><button class="btn-icone" data-action="fermer" aria-label="Fermer">${icone("x")}</button></div>
    <div class="f-chemin">${icone("map-pin")}<span>${echapper(cheminTexte(e) || "Tout en haut")}</span></div>
    <div class="scene" id="scene">
      ${svg ? `<div class="sc-plan">${svg}</div>` : ""}
      ${meuble ? `<div class="sc-facade"${svg ? " hidden" : ""}>${vueHTML(meuble.vue, optionsVue({ W: 330, maxH: 260, focus: chaine[iM - 1].id, objet: e.id }))}</div>` : ""}
      ${!svg && !meuble ? `<p class="vide">Pas de plan pour ce lieu</p>` : ""}
    </div>
    <div class="f-actions"><button class="btn plein" data-action="ouvrir">${icone("map-pin")}Y aller</button></div>`, "endroit", id);
  const scene = $("scene"), sv = scene.querySelector(".sc-plan svg"), fa = scene.querySelector(".sc-facade");
  const montrerFacade = () => { if (fa && fa.hidden) { fa.hidden = false; fa.classList.add("apparait"); ajusterEtiquettes(fa); vibrer("tic"); } };
  if (fa && !fa.hidden) ajusterEtiquettes(fa);
  const fin = () => { cancelAnimationFrame(animEndroit); clearTimeout(animEndroit); if (sv) sv.setAttribute("viewBox", boxTexte(b1)); montrerFacade(); };
  scene.addEventListener("click", fin);
  if (!sv || animationsReduites()) { fin(); return; }
  // Zoom doux (accélère puis ralentit) du plan entier vers la pièce, après un court temps de pause
  const t0 = performance.now() + 350, D = 900;
  const pas = now => {
    const t = Math.min(1, Math.max(0, (now - t0) / D)), s = t < .5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
    sv.setAttribute("viewBox", ["x", "y", "w", "h"].map(c => b0[c] + (b1[c] - b0[c]) * s).join(" "));
    if (t < 1) animEndroit = requestAnimationFrame(pas);
    else animEndroit = setTimeout(montrerFacade, 450);
  };
  animEndroit = requestAnimationFrame(pas);
}

// --- Sortir de l'inventaire (archive) ---
function ouvrirSortir(id) {
  const e = elements.get(id);
  if (!e) { fermerVoile(); return; }
  const n = descendants(id).length;
  ouvrirVoile(`<div class="f-tete"><h2>Sortir « ${echapper(e.nom)} »</h2><button class="btn-icone" data-action="fermer" aria-label="Fermer">${icone("x")}</button></div>
    ${n ? `<p class="f-type">avec son contenu (${n})</p>` : ""}
    <div class="raisons">${Object.entries(RAISONS).map(([k, r]) => `<button class="btn" data-raison="${k}">${r}</button>`).join("")}</div>
    <button class="lien-danger" data-action="supprimer">Supprimer pour de bon</button>`, "sortir", id);
}
function archiver(id, raison) {
  const e = elements.get(id);
  if (!e) return;
  const ids = [id, ...descendants(id)], le = Date.now();
  const copies = ids.map(i => elements.get(i));
  retour();
  ecrire(copies.map(x => ({ ...x, archive: { raison, le, de: cheminTexte(x), avec: x.id === id ? "" : id } })));
  vibrer("depot");
  afficherToast(`${e.nom} → Archive (${RAISONS[raison]})`, () => ecrire(copies));
}
const groupeArchive = id => [...elements.values()].filter(x => x.id === id || x.archive?.avec === id);
function restaurer(id) {
  const g = groupeArchive(id), e = elements.get(id);
  if (!e) return;
  // L'ancien contenant a disparu ou est archivé : tout en haut, « à ranger »
  const parentOk = elements.has(e.parent) && !elements.get(e.parent).archive;
  ecrire(g.map(x => x.id === id ? { ...x, archive: null, parent: parentOk ? x.parent : "", etat: parentOk ? x.etat : "aranger" } : { ...x, archive: null }));
  afficherToast(`${e.nom} restauré`, null);
  afficherArchive();
}
function supprimerDefinitif(id) {
  const g = groupeArchive(id), e = elements.get(id);
  if (!e || !confirm(`Supprimer « ${e.nom} »${g.length > 1 ? ` et son contenu (${g.length - 1})` : ""} pour de bon ? Impossible de revenir en arrière.`)) return;
  effacer(g.map(x => x.id));
  afficherArchive();
}
function afficherArchive() {
  const q = simplifier($("archive-cherche").value);
  const l = [...elements.values()].filter(e => e.archive && !e.archive.avec && (!q || simplifier(e.nom + " " + e.archive.de).includes(q)))
    .sort((a, b) => b.archive.le - a.archive.le);
  $("liste-archive").innerHTML = l.length ? l.map(e => {
    const n = groupeArchive(e.id).length - 1;
    return `<details class="a-ligne"><summary>${vignette(e)}<span class="l-txt"><span class="l-nom">${echapper(e.nom)}${n ? ` <span class="qte">+${n}</span>` : ""}</span>
      <span class="l-sous">${RAISONS[e.archive.raison]} · ${dateCourte(e.archive.le)}${e.archive.de ? " · " + echapper(e.archive.de) : ""}</span></span></summary>
      <div class="a-actions"><button class="btn" data-restaurer="${e.id}">${icone("undo")}Restaurer</button>
        <button class="btn danger" data-supprimer-def="${e.id}">${icone("trash")}Supprimer</button></div></details>`;
  }).join("") : `<p class="vide">Vide</p>`;
}

// --- Vérifier le contenu (mode inventaire) : pas coché = introuvable ---
function ouvrirVerifier(id) {
  const e = elements.get(id), kids = enfants(id);
  if (!e || !kids.length) { fermerVoile(); return; }
  ouvrirVoile(`<div class="f-tete"><h2>Vérifier « ${echapper(e.nom)} »</h2><button class="btn-icone" data-action="fermer" aria-label="Fermer">${icone("x")}</button></div>
    <div class="v-liste">${kids.map(k => `<label class="v-ligne"><input type="checkbox" data-verif="${k.id}"${k.etat === "introuvable" ? "" : " checked"}>
      ${vignette(k)}<span class="l-nom"><span class="l-n">${echapper(k.nom)}</span>${qteHTML(k)}</span></label>`).join("")}</div>
    <div class="f-actions"><button class="btn" data-action="verif-tout">Tout cocher</button><button class="btn plein" data-action="verif-fini">${icone("check")}Terminé</button></div>`, "verifier", id);
}
function finirVerifier() {
  const changes = [];
  document.querySelectorAll("[data-verif]").forEach(c => {
    const k = elements.get(c.dataset.verif);
    if (!k) return;
    if (!c.checked && k.etat !== "introuvable") changes.push({ ...k, etat: "introuvable" });
    if (c.checked && k.etat === "introuvable") changes.push({ ...k, etat: "" });
  });
  const manquants = [...document.querySelectorAll("[data-verif]")].filter(c => !c.checked).length;
  if (changes.length) ecrire(changes);
  if (!manquants) { eclat(); vibrer("succes"); }
  retour();
  afficherToast(manquants ? `${manquants} introuvable${manquants > 1 ? "s" : ""}` : "Tout est là", null);
}

let ignorerClic = false;   // juste après un glisser, le « clic » du lâcher ne doit rien ouvrir
document.addEventListener("click", ev => {
  if (ignorerClic) { ev.preventDefault(); ev.stopPropagation(); return; }
  const t = ev.target;
  const el = s => t.closest(s);
  let b;
  // Bulle « type » des barres d'ajout
  if ((b = el("[data-type-choisi]"))) { choisirType(b.dataset.typeChoisi); return; }
  if ((b = el("[data-choix-type]"))) { ouvrirChoixType(b); return; }
  if (choixType) { fermerChoixType(); if (!el("input, textarea")) return; }
  if ((b = el("[data-aller]"))) { const a = b.dataset.aller; a === "accueil" ? naviguer(hashSous && !COUCHES.includes(cleDe(hashSous)) ? hashSous : "") : naviguer(a); return; }
  if (t === $("ecran-reglages") || t === $("ecran-archive") || t === $("ecran-etiquettes") || t === $("ecran-icones") || t === $("ecran-garder")) { naviguer(hashSous && !COUCHES.includes(cleDe(hashSous)) ? hashSous : ""); return; }
  if ((b = el("[data-restaurer]"))) { restaurer(b.dataset.restaurer); return; }
  if ((b = el("[data-supprimer-def]"))) { supprimerDefinitif(b.dataset.supprimerDef); return; }
  // Je garde ?
  if ((b = el("[data-gq-rep]"))) { gqRepondre(+b.dataset.gqRep); return; }
  if ((b = el("[data-gq]"))) { if (b.dataset.gq === "prec") gqPrecedente(); else { Object.assign(gq, { etape: 0, rep: {}, pile: [], marque: null }); afficherGarder(); vibrer("tic"); } return; }
  // Réglages › Icônes
  if ((b = el("[data-icr-groupe]"))) { basculerIconeReglage("groupe", b.dataset.icrGroupe); return; }
  if ((b = el("[data-icr]"))) { basculerIconeReglage("icone", b.dataset.icr); return; }
  // Réglages › Statuts et tags
  if (el("#ecran-etiquettes") && !$("ecran-etiquettes").hidden) {
    if (el("[data-action-etiq='retour']")) { if (etiq.multi) retour(); else naviguer("reglages"); return; }
    if ((b = el("[data-multi-coche]"))) {
      const id = b.dataset.multiCoche;
      etiq.coches.has(id) ? etiq.coches.delete(id) : etiq.coches.add(id);
      vibrer("tic"); majMulti(); return;
    }
    if (el("[data-multi-ok]")) { finirMulti(); return; }
    if ((b = el("[data-etiq-menu]"))) { etiq.menu = etiq.menu === b.dataset.etiqMenu ? "" : b.dataset.etiqMenu; afficherEtiquettes(); return; }
    if ((b = el("[data-etiq-voir]"))) {
      const { sorte, val } = cleEtiq(b.dataset.etiqVoir);
      etiq.menu = "";
      $("recherche").value = sorte === "t" ? "#" + val : "";
      filtre = sorte === "s" ? val : "";
      naviguer("");
      return;
    }
    if ((b = el("[data-etiq-multi]"))) { etiq.multi = b.dataset.etiqMulti; etiq.menu = ""; etiq.coches.clear(); etiq.cherche = ""; afficherEtiquettes(); return; }
    if ((b = el("[data-etiq-suppr]"))) { supprimerEtiq(b.dataset.etiqSuppr); return; }
    if ((b = el("[data-etiq-nouveau]"))) { nouvelleEtiq(b.dataset.etiqNouveau); return; }
    if ((b = el("[data-etiq-coul]"))) {
      if (!peutEcrire()) return;
      const { sorte, val } = cleEtiq(etiq.ouvert), c = b.dataset.etiqCoul;
      if (sorte === "t") donnees.tagsCouleurs[val] = c;
      else donnees.statuts = donnees.statuts.map(s => s.id === val ? { ...s, couleur: c } : s);
      sauverDonnees(); vibrer("tic"); rafraichir();
      return;
    }
    if (el(".deplie")) return;   // dans l'éditeur ouvert (nom) : rien d'autre
    if ((b = el("[data-etiq]"))) {
      const k = b.dataset.etiq;

      etiq.ouvert = etiq.ouvert === k ? "" : k; etiq.menu = "";
      afficherEtiquettes(); vibrer("tic");
      return;
    }
    if (etiq.menu) { etiq.menu = ""; afficherEtiquettes(); }
  }

  // « Enregistrer les modifications ? »
  if ((b = el("[data-quitter]"))) {
    const r = b.dataset.quitter;
    $("voile").querySelector(".confirme")?.remove();
    if (r === "oui") enregistrerFormulaire(false);
    else if (r === "non") { form.lacher = true; retour(); }
    return;
  }
  if (el(".confirme")) { if (!el(".confirme-boite")) $("voile").querySelector(".confirme").remove(); return; }
  // Voile : toucher le fond sombre ferme
  if (t === $("voile")) { retour(); return; }
  if (!$("voile").hidden) {
    const menu = $("voile").querySelector(".menu");
    if (menu && !el(".menu-wrap")) menu.hidden = true;
    // Bulle ouverte (statut, tags, type, photo) : toucher ailleurs la referme
    if (form?.panneau && form.panneau !== "icone" && !el(".fm-bulle") && !el("[data-panneau]")) { form.panneau = ""; majForm(); }
    if (statutFiche && voileType === "fiche" && !el(".fm-bulle") && !el("[data-action='statut-fiche']")) { statutFiche = false; ouvrirFiche(voileId); return; }
    if ((b = el("[data-action]"))) {
      const a = b.dataset.action;
      if (a === "fermer") retour();
      else if (a === "menu") menu.hidden = !menu.hidden;
      else if (a === "plus-details" || a === "achat-voir") {
        const bloc = $("voile").querySelector(".f-plus"), bouton = $("voile").querySelector(".plus-details");
        const ouvre = a === "achat-voir" || bloc.hidden;
        bloc.hidden = !ouvre;
        bouton.setAttribute("aria-expanded", ouvre);
        bouton.querySelector("span span").textContent = ouvre ? "Moins de détails" : "Plus de détails";
        if (a === "achat-voir") bloc.scrollIntoView({ block: "nearest", behavior: animationsReduites() ? "auto" : "smooth" });
        vibrer("tic");
      }
      else if (a === "voir-photo") voirImage(elements.get(voileId).photo);
      else if (a === "statut-fiche") { statutFiche = !statutFiche; ouvrirFiche(voileId); vibrer("tic"); }
      else if (a === "modifier") remplacer("modifier=" + voileId);
      else if (a === "ajouter-ici") remplacer("ajouter=" + voileId);
      else if (a === "supprimer") supprimer(voileId);
      else if (a === "sortir") remplacer("sortir=" + voileId);
      else if (a === "principal") {   // un seul lieu principal
        const e = elements.get(voileId), devient = !e.principal;
        ecrire([...elements.values()].filter(x => x.principal && x.id !== e.id).map(x => ({ ...x, principal: false })).concat([{ ...e, principal: devient }]));
        afficherToast(devient ? `${e.nom} : lieu principal` : `${e.nom} n'est plus le lieu principal`, null);
      }
      else if (a === "endroit") remplacer("endroit=" + voileId);
      else if (a === "verifier") remplacer("verifier=" + voileId);
      else if (a === "verif-tout") $("voile").querySelectorAll("[data-verif]").forEach(c => { c.checked = true; });
      else if (a === "verif-fini") finirVerifier();
      else if (a === "retrouve") { const e = elements.get(voileId); ecrire([{ ...e, etat: "" }]); afficherToast(`${e.nom} retrouvé`, null); }
      else if (a === "qte-plus" || a === "qte-moins") {
        const e = elements.get(voileId);
        sensQte = a === "qte-plus" ? "haut" : "bas"; vibrer("tic");
        ecrire([{ ...e, quantite: Math.max(0, e.quantite + (a === "qte-plus" ? 1 : -1)) }]);
      }
      else if (a === "facture") voirImage(elements.get(voileId).achat.facture);
      else if (a === "facture-photo") $("f-fichier-facture").click();
      else if (a === "retirer-facture") { form.facture = ""; majFactureForm(); }
      else if (a === "deplacer") remplacer("deplacer=" + voileId);
      else if (a === "plan-dessiner") remplacer("plan=" + voileId);
      else if (a === "vue-modifier") remplacer("vue=" + voileId);
      else if (a === "vue-retirer") {   // seul le dessin part : les éléments reliés restent
        const e = elements.get(voileId);
        ecrire([{ ...e, vue: null }]);
        afficherToast("Vue de face retirée", () => ecrire([e]));
      }
      else if (a === "ouvrir") {
        const e = elements.get(voileId);
        if (e.type === "boite" || e.type === "objet") aller("boite=" + e.id);   // même vide : le pop-up permet d'y ajouter
        else if (estContenant(e)) ouvrirElement(e, null);
        else { aSurligner = e.id; $("recherche").value = ""; remplacer(e.parent ? "dans=" + e.parent : ""); }
      }
      else if (a === "photo") $("f-fichier").click();
      else if (a === "retirer-photo") { form.photo = ""; majPhotoForm(); }
      else if (a === "enreg-autre") enregistrerFormulaire(true);
      else if (a === "photo-menu") { if (form.photo) { form.panneau = form.panneau === "photo" ? "" : "photo"; majForm(); } else $("f-fichier").click(); }
      else if (a === "note-ajout") { b.hidden = true; $("f-note").hidden = false; $("f-note").focus(); ajusterNote(); }
      else if (a === "achat-form") { $("fm-achat").hidden = !$("fm-achat").hidden; vibrer("tic"); }
      else if (a === "fqte-plus" || a === "fqte-moins") {
        const q = $("f-qte"), v = parseInt(q.value, 10);
        q.value = a === "fqte-plus" ? (Number.isFinite(v) ? v + 1 : 1) : (Number.isFinite(v) && v > 0 ? v - 1 : Number.isFinite(v) ? 0 : "");
        vibrer("tic");
      }
      return;
    }
    if ((b = el("[data-raison]"))) { archiver(voileId, b.dataset.raison); return; }
    // --- Formulaire : panneaux qui se déplient (un seul à la fois), icône, couleur, statut, tags ---
    if ((b = el("[data-panneau]"))) {
      form.panneau = form.panneau === b.dataset.panneau ? "" : b.dataset.panneau;
      form.cherche = "";
      majForm(); vibrer("tic");
      if (form.panneau === "tags" && matchMedia("(pointer: fine)").matches) $("f-tag-cherche")?.focus();   // tel : pas de clavier imposé
      return;
    }
    if ((b = el("[data-ic]"))) { form.ic = b.dataset.ic; majForm(true); $("voile").querySelectorAll("[data-ic]").forEach(x => x.setAttribute("aria-pressed", x.dataset.ic === form.ic)); vibrer("tic"); return; }
    if ((b = el("[data-couleur]"))) { form.couleur = b.dataset.couleur; majForm(true); $("voile").querySelectorAll("[data-couleur]").forEach(x => x.setAttribute("aria-pressed", x.dataset.couleur === form.couleur)); vibrer("tic"); return; }
    if ((b = el("[data-fstatut]"))) {
      form.etat = b.dataset.fstatut;
      if (form.etat === "aranger") form.mobile = false;   // « à ranger » et « mobile » s'excluent
      form.panneau = ""; majForm(); vibrer("tic"); return;
    }
    if (el("[data-fmobile]")) {
      form.mobile = !form.mobile;
      if (form.mobile && form.etat === "aranger") form.etat = "";
      majForm(); vibrer("tic"); return;
    }
    if ((b = el("[data-ftag]"))) { basculerTag(b.dataset.ftag); return; }
    // Statut changé directement depuis la fiche
    if ((b = el("[data-sstatut]"))) {
      const e = elements.get(voileId), etat = b.dataset.sstatut;
      statutFiche = false; vibrer("tic");
      ecrire([{ ...e, etat, mobile: etat === "aranger" ? false : e.mobile }]);
      return;
    }
    if (el("[data-smobile]")) {
      const e = elements.get(voileId);
      vibrer("tic");
      ecrire([{ ...e, mobile: !e.mobile, etat: !e.mobile && e.etat === "aranger" ? "" : e.etat }]);
      return;
    }
    if ((b = el("[data-ftag-creer]"))) { basculerTag(b.dataset.ftagCreer); form.cherche = ""; $("f-tag-cherche").value = ""; majGrilleTags(); return; }
    if ((b = el("[data-ans]"))) {   // garantie = date d'achat (ou aujourd'hui) + 1 ou 2 ans
      const d = $("f-date").value ? new Date($("f-date").value + "T12:00") : new Date();
      d.setFullYear(d.getFullYear() + +b.dataset.ans);
      $("f-garantie").value = d.toISOString().slice(0, 10);
      majAchatResume();
      return;
    }
    if ((b = el("[data-ouvrir-k]"))) {   // contenu de la fiche (tuile ou ligne)
      const k = elements.get(b.dataset.ouvrirK);
      if (k) { $("recherche").value = ""; ouvrirElement(k, b); }
      return;
    }
    if ((b = el("[data-vers]"))) { $("recherche").value = ""; remplacer(b.dataset.vers ? "dans=" + b.dataset.vers : ""); return; }
    if ((b = el("[data-tag]"))) { $("recherche").value = "#" + b.dataset.tag; filtre = ""; remplacer(""); return; }
    if ((b = el("[data-type]"))) {
      form.type = b.dataset.type;
      if (form.accueil) form.parent = parentAccueil(form.type);
      form.panneau = ""; majForm(); vibrer("tic");
      return;
    }
    if ((b = el("[data-dest]"))) { const id = voileId; retour(); deplacer(id, b.dataset.dest); return; }
    return;
  }

  // Accueil
  // Section « Tout » (icône liste en haut) : Objets ou Escalier, le dernier mode choisi est retenu
  if ((b = el("[data-onglet]"))) {
    const k = b.dataset.onglet;
    changerReglage("vueTout", k);   // liste (avec l'emplacement) / compacte / escalier : retenu sur cet appareil
    remplacer(k === "escalier" ? "escalier" : "objets");
    window.scrollTo(0, 0);
    return;
  }
  if (el("[data-action='chercher-ici']")) {
    rechercheIci = !rechercheIci;
    if (!rechercheIci) $("recherche").value = "";
    afficherAccueil();
    if (rechercheIci) $("recherche").focus();
    return;
  }
  if ((b = el("[data-ajout-type]"))) { typeAjout = b.dataset.ajoutType; aller("ajouter="); return; }
  if (el("[data-action='menu']")) { ouvrirMenu(!menuOuvert); return; }
  if (el("[data-action='nord']")) {   // boussole : le plan revient doucement au nord
    const svg = $("plan").querySelector(".plan-vue"), lieu = $("plan").dataset.lieu, r0 = Number(svg?.dataset.rot) || 0;
    noterRotation(lieu, 0);
    if (!svg || animationsReduites()) { afficherAccueil(); return; }
    const t0 = performance.now(), pas = now => {
      const t = Math.min(1, (now - t0) / 350);
      appliquerRotation(svg, r0 * (1 - t) * (1 - t));
      if (t < 1) requestAnimationFrame(pas); else afficherAccueil();
    };
    requestAnimationFrame(pas);
    return;
  }
  if ((b = el("[data-tri]"))) { changerReglage("triObjets", b.dataset.tri); afficherAccueil(); return; }
  if ((b = el("[data-plier]"))) { plier(b.dataset.plier); afficherAccueil(); return; }
  if ((b = el("[data-filtre]"))) { filtre = filtre === b.dataset.filtre ? "" : b.dataset.filtre; afficherAccueil(); return; }
  // Pop-up des boîtes
  if ((b = el("[data-pb]"))) {
    const a = b.dataset.pb, haut = pileBoites.at(-1)?.id;
    if (a === "retour") retour();
    else if (a === "fermer") naviguer(COUCHES.includes(cleDe(hashSous)) ? "" : hashSous);
    else if (a === "plein" && haut) { fermerBoites(true); aller("dans=" + haut); }
    return;
  }
  if (t.classList.contains("pb-fond")) { naviguer(COUCHES.includes(cleDe(hashSous)) ? "" : hashSous); return; }
  if ((b = el("[data-dans]"))) { $("recherche").value = ""; b.dataset.dans && !b.hasAttribute("data-accueil") ? aller("dans=" + b.dataset.dans) : remplacer(""); return; }
  if ((b = el("[data-fiche]"))) { aller("fiche=" + b.dataset.fiche); return; }
  if ((b = el("[data-plan-edit]"))) { aller("plan=" + b.dataset.planEdit); return; }
  // Vue de face
  if ((b = el("[data-ouvre]"))) {
    const e = elements.get(b.dataset.ouvre);
    ouvrirElement(e, b);
    return;
  }
  if ((b = el("[data-vue-edit]"))) { aller("vue=" + b.dataset.vueEdit); return; }
  if ((b = el(".vf [data-lien]"))) {   // case reliée de la vue de face : l'ouvrir
    const e = elements.get(b.dataset.lien);
    ouvrirElement(e, b);
    return;
  }
  if (el("[data-action='plan-replier']")) { changerReglage("planReplie", !reglages.planReplie); afficherAccueil(); return; }
  if ((b = el(".plan-vue [data-lien]"))) {
    const e = elements.get(b.dataset.lien);
    ouvrirElement(e, b);
    return;
  }
  if (el("[data-action='tout-montrer']")) { toutMontrer = !toutMontrer; vibrer("tic"); rendreAnime(afficherAccueil); return; }
  if ((b = el(".b-tete"))) { ouvrirElement(elements.get(b.dataset.id), b); return; }
  if (t.closest("#ar-photo")) { $("ar-fichier").click(); return; }
  if (el("[data-action='ajouter-popup']")) { typeAjout = "objet"; aller("ajouter="); return; }
  if ((b = el(".ligne, .tuile"))) {
    const e = elements.get(b.dataset.id);
    if (!e) return;
    const enRecherche = !!$("recherche").value.trim();
    if (estContenant(e) && !enRecherche) ouvrirElement(e, b);
    else aller("fiche=" + e.id);
  }
}, true);

document.addEventListener("submit", ev => {
  ev.preventDefault();
  if (ev.target.id === "form") enregistrerFormulaire(false);
  else if (ev.target.id === "ajout-rapide") { ajouterRapide(); $("ar-nom").focus(); }
  else if (ev.target.classList.contains("pb-ajout")) ajouterDansBoite(ev.target);
});
$("ar-type").addEventListener("change", majBarreAjout);
$("ar-fichier").addEventListener("change", async ev => {
  const f = ev.target.files?.[0];
  ev.target.value = "";
  if (!f) return;
  try { ar.photo = await reduirePhoto(f); majBarreAjout(); $("ar-nom").focus(); }
  catch (e) { afficherToast("Photo illisible", null); }
});
document.addEventListener("input", ev => {
  if (ev.target.id === "ar-nom") majBarreAjout();
  else if (ev.target.id === "recherche") afficherAccueil();
  else if (ev.target.id === "archive-cherche") afficherArchive();
  else if (ev.target.id === "f-tag-cherche") { form.cherche = ev.target.value; majGrilleTags(); }
  else if (ev.target.id === "f-ic-cherche") { form.icCherche = ev.target.value; $("fm-ic-grilles").innerHTML = grillesIconesHTML(); }
  else if (ev.target.id === "f-note" || ev.target.id === "f-sert") ajusterNote();
  else if (["f-date", "f-prix", "f-garantie"].includes(ev.target.id)) majAchatResume();
  else if (ev.target.id === "f-nom") ev.target.classList.remove("manque");
  else if (ev.target.id === "multi-cherche") { etiq.cherche = ev.target.value; majMulti(); }
});
document.addEventListener("change", ev => {
  if (ev.target.dataset.verif) vibrer("tic");
  if (ev.target.id === "etiq-nom" && etiq.ouvert) renommerEtiq(etiq.ouvert, ev.target.value);
  if (ev.target.id === "esc-de" || ev.target.id === "esc-a") { changerReglage(ev.target.id === "esc-de" ? "escDe" : "escA", ev.target.value); afficherAccueil(); }
});
document.addEventListener("change", async ev => {
  const id = ev.target.id, f = ev.target.files?.[0];
  if (!f || (id !== "f-fichier" && id !== "f-fichier-facture")) return;
  try {
    // Facture : plus grande, pour pouvoir lire le texte
    if (id === "f-fichier") { form.photo = await reduirePhoto(f); majPhotoForm(); }
    else { form.facture = await reduirePhoto(f, 1100, 200000); majFactureForm(); }
  } catch (e) { afficherToast("Photo illisible", null); }
});
$("effacer-recherche").addEventListener("click", () => { $("recherche").value = ""; afficherAccueil(); $("recherche").focus(); });
document.addEventListener("keydown", ev => {
  if (ev.key === "Escape" && (!$("voile").hidden || pileBoites.length)) retour();
  // Entrée dans le nom = enregistrer (pas de saut à la ligne inutile)
  if (ev.key === "Enter" && ev.target.id === "f-nom") { ev.preventDefault(); enregistrerFormulaire(false); }
  if (ev.key === "Enter" && ev.target.id === "etiq-nom") { ev.preventDefault(); ev.target.blur(); }
  if (ev.key === "Enter" && ev.target.id === "f-sert") { ev.preventDefault(); enregistrerFormulaire(false); }   // une seule ligne : Entrée = enregistrer
  // Entrée dans « chercher un tag » : ajoute (ou crée) le tag tapé, sans enregistrer la fiche
  if (ev.key === "Enter" && ev.target.id === "f-tag-cherche") {
    ev.preventDefault();
    if (ev.target.value.trim()) { basculerTag(ev.target.value); form.cherche = ""; ev.target.value = ""; majGrilleTags(); }
  }
});
$("btn-connexion").addEventListener("click", seConnecter);

// ---------- 7. Glisser : réordonner ou ranger ailleurs (v0.9.3) ----------
// Téléphone : appui long (0,4 s) puis glisser. PC : glisser direct à la souris. Une étiquette suit le doigt.
// - Dans la même liste : les autres s'écartent en douceur ; lâcher = nouvel ordre (champ « ordre », synchronisé).
// - Rester ½ s au centre d'un contenant : il s'allume (lâcher = ranger dedans) ; encore 0,7 s : il s'ouvre.
// - Zone « Sortir » en haut : le contenant au-dessus et les étages plus haut, en grosses cibles.
// - Pop-up d'une boîte : lâcher hors de la carte = dans le contenant d'en dessous.
// Au doigt : événements « touch » (Chrome Android interrompt les gestes « pointer »), écoutés sur l'élément
// touché lui-même. Piège corrigé : quand un autre endroit s'ouvrait en route, l'élément touché quittait la page,
// la fin du geste n'arrivait plus au document, le glisser restait « coincé » et bloquait le défilement.
let glisse = null;
const PRENDRE_APRES = 400, DEDANS_APRES = 500, OUVRIR_APRES = 700;
const SEL_ITEM = ".ligne, .tuile";
function brancherGlisser(zone) {
  zone.addEventListener("touchstart", ev => {
    if (ev.touches.length !== 1) return;
    if (glisse) finirGlisse(false);   // filet de sécurité : un glisser resté ouvert
    const ligne = ev.target.closest(SEL_ITEM);
    if (!ligne || ev.target.closest("[data-plier]") || $("recherche").value.trim()) return;
    const el = ev.target, t0 = ev.touches[0], depart = { x: t0.clientX, y: t0.clientY }, id = t0.identifier;
    const minuteur = setTimeout(() => attraper(ligne, depart), PRENDRE_APRES);
    const trouver = e => [...e.changedTouches].find(t => t.identifier === id);
    const bouger = e => {
      const t = trouver(e);
      if (!t) return;
      if (!glisse) {   // avant l'appui long : un doigt qui bouge = défilement normal
        if (Math.hypot(t.clientX - depart.x, t.clientY - depart.y) > 10) { clearTimeout(minuteur); retirer(); }
        return;
      }
      e.preventDefault();
      suivreGlisse(t.clientX, t.clientY);
    };
    const lacher = e => {
      if (!trouver(e)) return;
      clearTimeout(minuteur); retirer();
      if (glisse) { e.preventDefault(); finirGlisse(e.type === "touchend"); }
    };
    const retirer = () => {
      el.removeEventListener("touchmove", bouger);
      el.removeEventListener("touchend", lacher);
      el.removeEventListener("touchcancel", lacher);
    };
    el.addEventListener("touchmove", bouger, { passive: false });
    el.addEventListener("touchend", lacher, { passive: false });
    el.addEventListener("touchcancel", lacher);
  }, { passive: true });
  zone.addEventListener("pointerdown", ev => {
    if (ev.pointerType !== "mouse" || ev.button > 0 || glisse) return;
    const ligne = ev.target.closest(SEL_ITEM);
    if (!ligne || ev.target.closest("[data-plier]") || $("recherche").value.trim()) return;
    const depart = { x: ev.clientX, y: ev.clientY };
    const bouger = e => {
      if (!glisse) { if (Math.hypot(e.clientX - depart.x, e.clientY - depart.y) > 8) attraper(ligne, depart); else return; }
      suivreGlisse(e.clientX, e.clientY);
    };
    const lacher = e => {
      document.removeEventListener("pointermove", bouger);
      document.removeEventListener("pointerup", lacher);
      if (glisse) finirGlisse(e.type === "pointerup");
    };
    document.addEventListener("pointermove", bouger);
    document.addEventListener("pointerup", lacher);
  });
  // Appui long : pas de menu du téléphone ni de sélection de texte sur les lignes
  zone.addEventListener("contextmenu", ev => { if (ev.target.closest(SEL_ITEM)) ev.preventDefault(); });
}
brancherGlisser($("liste"));
brancherGlisser($("vue-onglet"));
brancherGlisser($("boites"));

function attraper(ligne, depart) {
  const e = elements.get(ligne.dataset.id);
  if (!e || !ligne.isConnected) return;
  const etiquette = document.createElement("div");
  etiquette.className = "etiquette";
  etiquette.innerHTML = `${vignette(e)}<span>${echapper(e.nom)}</span>`;
  document.body.appendChild(etiquette);
  ligne.classList.add("souleve");
  // Réordonner seulement si toute la liste a le même contenant (pas dans « Tout montrer » ni la recherche)
  const freres = [...ligne.parentElement.children].filter(x => x.matches(SEL_ITEM));
  const memeParent = freres.every(x => elements.get(x.dataset.id)?.parent === e.parent);
  glisse = { id: e.id, ligne, liste: ligne.parentElement, ordre0: freres.map(x => x.dataset.id).join(), triable: memeParent && freres.length > 1,
    etiquette, x: depart.x, y: depart.y, cible: null, dedans: "", attente: null, minuteur: 0, interdits: new Set([e.id, ...descendants(e.id)]), defile: 0 };
  montrerSortir(e);
  placerEtiquette();
  vibrer("prise");
  defilerAuto();
}
// Zone « Sortir » : le contenant au-dessus de celui où est l'objet, puis les étages plus haut
function montrerSortir(e) {
  const p = elements.get(e.parent);
  if (!p) return;
  const etages = [...ancetres(p)].reverse().slice(0, 3);
  const z = document.createElement("div");
  z.className = "sortir";
  z.innerHTML = `<span class="h4">Sortir</span>` + etages.map((a, i) => `<div class="sortir-cible${i ? "" : " premier"}" data-dans="${a.id}">${icone(i ? icDe(a) : "arrow-left")}<span>${echapper(a.nom)}</span></div>`).join("")
    + (etages.length < ancetres(p).length || !etages.length ? "" : `<div class="sortir-cible" data-dans="">${icone("home")}<span>Tout en haut</span></div>`);
  document.body.appendChild(z);
  glisse.sortir = z;
}
function placerEtiquette() { glisse.etiquette.style.transform = `translate(${glisse.x - 22}px, ${glisse.y - 62}px)`; }   // au-dessus du doigt
function suivreGlisse(x, y) {
  const g = glisse;
  g.x = x; g.y = y;
  placerEtiquette();
  const surSortir = g.sortir && y < g.sortir.getBoundingClientRect().bottom + 8;
  g.defile = surSortir ? 0 : y < 120 ? -1 : y > innerHeight - 140 ? 1 : 0;
  chercherCible();
}
const elementVise = c => c && (c.dataset.lien && !elements.has(c.dataset.lien) ? null : c);
function chercherCible() {
  const g = glisse, sous = document.elementFromPoint(g.x, g.y);
  if (!sous) return;
  // 1. Réordonner : une ligne / tuile de la même liste, hors de son centre (le centre d'un contenant = « dedans »)
  const item = sous.closest(SEL_ITEM);
  if (item && item !== g.ligne && item.parentElement === g.liste && g.triable) {
    const r = item.getBoundingClientRect(), tuile = item.classList.contains("tuile");
    const vise = elements.get(item.dataset.id);
    const centre = vise && estContenant(vise) && Math.abs(g.x - (r.left + r.width / 2)) < r.width * .25 && Math.abs(g.y - (r.top + r.height / 2)) < r.height * .3;
    if (!centre) {
      viser(null);
      const avant = tuile ? g.x < r.left + r.width / 2 : g.y < r.top + r.height / 2;
      const ref = avant ? item : item.nextElementSibling;
      if (ref !== g.ligne && g.ligne.nextElementSibling !== ref) deplacerDOM(g.ligne, ref);
      return;
    }
  }
  // 2. Un endroit où ranger
  let c = elementVise(sous.closest(".sortir-cible") || item || sous.closest(".b-tete") ||sous.closest(".fil-bout") || sous.closest(".puce-piece") || sous.closest(".cl-tete")
    || sous.closest(".plan-vue [data-lien]") || sous.closest(".vf-puce.contenant") || sous.closest(".vf [data-lien]") || sous.closest(".pb-fond"));
  if (c?.classList.contains("ligne") || c?.classList.contains("tuile")) { const v = elements.get(c.dataset.id); if (!v || !estContenant(v)) c = null; }
  // 3. Ailleurs sur la liste (ou l'en-tête, ou la carte d'une boîte) : ranger ici
  if (!c && (sous.closest("#liste") || sous.closest("#tete")) && !$("liste").hidden && $("boites").hidden) c = $("liste");
  if (!c && sous.closest(".pb")) c = sous.closest(".pb").querySelector(".pb-liste");
  if (c && g.interdits.has(cibleId(c))) c = null;
  viser(c);
}
// Une cible : la liste = tout de suite ; un contenant de la liste = ½ s immobile pour « dedans », puis 0,7 s pour l'ouvrir ;
// une cible « endroit » (Sortir, chemin, pièce, plan, vue de face, fond d'une boîte) = tout de suite, l'ouvrir après ½ s.
function viser(c) {
  const g = glisse;
  if (c === g.cible) { if (g.attente && Math.hypot(g.x - g.attente.x, g.y - g.attente.y) > 16) armer(c); return; }
  g.cible?.classList.remove("cible");
  g.cible = c; g.dedans = "";
  armer(c);
}
function armer(c) {
  const g = glisse;
  clearTimeout(g.minuteur);
  g.anneau?.remove(); g.anneau = null; g.attente = null;
  if (!c) return;
  const id = cibleId(c), dansListe = c.classList.contains("ligne") || c.classList.contains("tuile");
  const estIci = id === (elements.get(g.id)?.parent || "");
  if (!dansListe && !estIci) c.classList.add("cible");
  const vise = elements.get(id);
  const ouvrable = !c.classList.contains("liste") && !c.classList.contains("pb-liste") && !c.classList.contains("pb-fond") && (id === "" || (vise && estContenant(vise)));
  if (!ouvrable && !dansListe) return;
  g.attente = { x: g.x, y: g.y };
  const tourner = (ms, fin) => {
    g.anneau?.remove();
    g.anneau = document.createElement("div");
    g.anneau.className = "anneau";
    g.anneau.style.transform = `translate(${g.x - 28}px, ${g.y - 28}px)`;
    g.anneau.style.animationDuration = ms + "ms";
    document.body.appendChild(g.anneau);
    g.minuteur = setTimeout(() => { if (glisse === g && g.cible === c) fin(); }, ms);
  };
  const ouvrir = () => {
    vibrer("ouvre");
    g.anneau?.remove(); g.anneau = null; g.attente = null;
    g.cible?.classList.remove("cible"); g.cible = null; g.dedans = "";
    fermerBoites(true);
    naviguer(id ? "dans=" + id : "");
    // La page a changé sous le doigt : nouvelle liste, la ligne glissée n'y est plus (on ne réordonne plus)
    g.liste = null; g.triable = false;
    setTimeout(() => { if (glisse === g) chercherCible(); }, 80);
  };
  if (dansListe) tourner(DEDANS_APRES, () => { g.dedans = id; c.classList.add("cible"); vibrer("tic"); if (ouvrable) tourner(OUVRIR_APRES, ouvrir); });
  else tourner(DEDANS_APRES, ouvrir);
}
// Réordonner : la ligne soulevée change de place, les autres glissent vers leur nouvelle place (FLIP)
function deplacerDOM(noeud, ref) {
  const autres = [...noeud.parentElement.children].filter(x => x !== noeud && x.matches(SEL_ITEM));
  const avant = new Map(autres.map(x => [x, x.getBoundingClientRect()]));
  noeud.parentElement.insertBefore(noeud, ref);
  vibrer("tic");
  if (animationsReduites()) return;
  autres.forEach(x => {
    const a = avant.get(x), b = x.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
    if (dx || dy) x.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 180, easing: "cubic-bezier(.2,.8,.3,1)" });
  });
}
function defilerAuto() {
  if (!glisse) return;
  if (glisse.defile) { window.scrollBy(0, glisse.defile * 9); chercherCible(); }
  requestAnimationFrame(defilerAuto);
}
function finirGlisse(ok) {
  const g = glisse; glisse = null;
  clearTimeout(g.minuteur); g.anneau?.remove(); g.sortir?.remove();
  g.ligne.classList.remove("souleve");
  document.querySelectorAll(".souleve").forEach(x => x.classList.remove("souleve"));
  g.cible?.classList.remove("cible");
  ignorerClic = true; setTimeout(() => { ignorerClic = false; }, 60);
  // Sur une ligne / tuile sans avoir attendu « dedans » : on range dans l'endroit ouvert (la liste qui la contient)
  const surItem = g.cible && (g.cible.classList.contains("ligne") || g.cible.classList.contains("tuile"));
  const dest = g.dedans || (g.cible && !surItem ? cibleId(g.cible) : surItem ? g.cible.parentElement.closest("[data-depot]")?.dataset.depot ?? null : null);
  if (ok && dest != null && dest !== (elements.get(g.id)?.parent || "")) { poser(g, dest); return; }
  g.etiquette.remove();
  // Nouvel ordre (même liste, même contenant) : enregistré ; sinon on remet l'affichage d'aplomb
  const ordre = g.liste?.isConnected ? [...g.liste.children].filter(x => x.matches(SEL_ITEM)).map(x => x.dataset.id) : [];
  if (ok && g.triable && ordre.join() !== g.ordre0) {
    const maj = ordre.map((id, i) => elements.get(id)).filter((x, i) => x && x.ordre !== i).map(x => ({ ...x, ordre: ordre.indexOf(x.id) }));
    if (maj.length) ecrire(maj);
    vibrer("depot");
  } else if (g.ordre0 && ordre.join() !== g.ordre0) rafraichir();
}
// L'objet « se pose » : l'étiquette file vers la destination en rapetissant, puis la ligne d'arrivée rebondit
function poser(g, dest) {
  const vise = g.cible?.getBoundingClientRect?.();
  deplacer(g.id, dest);
  vibrer("depot");
  const arrivee = document.querySelector(`#liste [data-id="${dest}"]`) || document.querySelector(`#liste [data-id="${g.id}"]`);
  if (animationsReduites() || !vise) { g.etiquette.remove(); return; }
  const r = arrivee?.getBoundingClientRect() || vise;
  setTimeout(() => g.etiquette.remove(), 600);   // filet de sécurité si l'animation ne se termine pas
  g.etiquette.animate([{ transform: g.etiquette.style.transform, opacity: 1 },
    { transform: `translate(${r.left + 20}px, ${r.top + r.height / 2 - 18}px) scale(.45)`, opacity: .2 }],
    { duration: 260, easing: "cubic-bezier(.5,0,.75,0)" }).finished.then(() => {
    g.etiquette.remove();
    arrivee?.animate([{ transform: "scale(1)" }, { transform: "scale(1.035)" }, { transform: "scale(1)" }], { duration: 320, easing: "ease-out" });
  });
}
// Id visé : dessin du plan / vue de face = son lien ; liste = l'endroit ouvert ; fond d'une boîte = le contenant d'en dessous
const cibleId = c => c.dataset.lien ?? c.dataset.ouvre ?? c.dataset.id ?? c.dataset.dans ?? c.dataset.depot;

// ---------- Plan de l'accueil : déplacer (1 doigt, souris), zoomer et tourner (2 doigts, molette) ----------
// Comme une carte : la rotation est libre et retenue sur ce téléphone (par lieu) ; la boussole remet le nord.
// Marche aussi avec un 2e doigt pendant qu'on glisse un objet avec le 1er.
const CLE_ROT = "inv-rotations";
const lireRotations = () => { try { return JSON.parse(localStorage.getItem(CLE_ROT)) || {}; } catch (e) { return {}; } };
const lireRotation = id => Number(lireRotations()[id]) || 0;
function noterRotation(id, rot) {
  const r = lireRotations();
  r[id] = Math.round((((rot % 360) + 540) % 360 - 180) * 10) / 10;   // entre -180 et 180
  try { localStorage.setItem(CLE_ROT, JSON.stringify(r)); } catch (e) { /* rien */ }
}
const pv = { ptrs: new Map(), svg: null, vb0: null, d0: 0, a0: 0, m0: null, Pp: null, rot0: 0, bouge: false, tourne: false };
const lireVB = svg => { const [x, y, w, h] = svg.getAttribute("viewBox").split(" ").map(Number); return { x, y, w, h }; };
function echellePlan(svg, vb) { const r = svg.getBoundingClientRect(); return { r, s: Math.max(vb.w / r.width, vb.h / r.height) }; }
// Rotation d'un point autour du centre du plan (repère « écran » <-> repère du plan)
function tournerPt([x, y], deg, svg) {
  const cx = +svg.dataset.cx, cy = +svg.dataset.cy, r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c];
}
function appliquerRotation(svg, rot) {
  svg.dataset.rot = rot;
  svg.querySelector(".pl-rot").setAttribute("transform", `rotate(${rot} ${svg.dataset.cx} ${svg.dataset.cy})`);
  const b = $("plan").querySelector(".boussole");
  if (b) { b.hidden = Math.abs(((rot % 360) + 540) % 360 - 180) < 1; b.querySelector("svg").style.transform = `rotate(${rot}deg)`; }
}
function departGeste() {
  const p = [...pv.ptrs.values()], svg = pv.svg;
  pv.vb0 = lireVB(svg);
  pv.rot0 = Number(svg.dataset.rot) || 0;
  pv.m0 = p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : { ...p[0] };
  pv.d0 = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1 : 0;
  pv.a0 = p.length > 1 ? Math.atan2(p[1].y - p[0].y, p[1].x - p[0].x) : 0;
  pv.tourne = false;
  // Point du plan (non tourné) sous le centre des doigts : il restera sous les doigts
  const { r, s } = echellePlan(svg, pv.vb0), cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const racine = [pv.vb0.x + pv.vb0.w / 2 + (pv.m0.x - cx) * s, pv.vb0.y + pv.vb0.h / 2 + (pv.m0.y - cy) * s];
  pv.Pp = tournerPt(racine, -pv.rot0, svg);
}
$("plan").addEventListener("pointerdown", ev => {
  const svg = ev.target.closest(".plan-vue");
  if (!svg || (glisse && ev.pointerId === glisse.doigt)) return;
  pv.svg = svg;
  pv.ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  if (pv.ptrs.size === 1) pv.bouge = false;
  departGeste();
});
document.addEventListener("pointermove", ev => {
  if (!pv.ptrs.has(ev.pointerId)) return;
  pv.ptrs.set(ev.pointerId, { x: ev.clientX, y: ev.clientY });
  const p = [...pv.ptrs.values()], vb0 = pv.vb0, { r, s } = echellePlan(pv.svg, vb0);
  const m = p.length > 1 ? { x: (p[0].x + p[1].x) / 2, y: (p[0].y + p[1].y) / 2 } : p[0];
  if (!pv.bouge && Math.hypot(m.x - pv.m0.x, m.y - pv.m0.y) < 5 && p.length < 2) return;
  pv.bouge = true;
  let z = 1, rot = pv.rot0;
  if (p.length > 1) {
    z = Math.min(8, Math.max(0.15, pv.d0 / (Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) || 1)));
    // Rotation : seulement après un vrai mouvement de rotation (sinon un simple pincer tournerait un peu)
    let da = (Math.atan2(p[1].y - p[0].y, p[1].x - p[0].x) - pv.a0) * 180 / Math.PI;
    da = ((da + 540) % 360) - 180;
    if (Math.abs(da) > 10) pv.tourne = true;
    if (pv.tourne) rot = pv.rot0 + da;
  }
  if (rot !== Number(pv.svg.dataset.rot)) appliquerRotation(pv.svg, rot);
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const [qx, qy] = tournerPt(pv.Pp, rot, pv.svg);
  const w = vb0.w * z, h = vb0.h * z, s2 = s * z;
  pv.svg.setAttribute("viewBox", `${qx - (m.x - cx) * s2 - w / 2} ${qy - (m.y - cy) * s2 - h / 2} ${w} ${h}`);
});
const finGestePlan = ev => {
  if (!pv.ptrs.has(ev.pointerId)) return;
  pv.ptrs.delete(ev.pointerId);
  if (pv.bouge) { ignorerClic = true; setTimeout(() => { ignorerClic = false; }, 60); }
  if (pv.tourne && $("plan").dataset.lieu) noterRotation($("plan").dataset.lieu, Number(pv.svg.dataset.rot));
  if (pv.ptrs.size) departGeste();
};
document.addEventListener("pointerup", finGestePlan);
document.addEventListener("pointercancel", finGestePlan);
$("plan").addEventListener("wheel", ev => {
  const svg = ev.target.closest(".plan-vue");
  if (!svg) return;
  ev.preventDefault();
  const vb = lireVB(svg), { r, s } = echellePlan(svg, vb), z = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const px = vb.x + vb.w / 2 + (ev.clientX - cx) * s, py = vb.y + vb.h / 2 + (ev.clientY - cy) * s;
  const w = vb.w * z, h = vb.h * z;
  svg.setAttribute("viewBox", `${px - (ev.clientX - cx) * s * z - w / 2} ${py - (ev.clientY - cy) * s * z - h / 2} ${w} ${h}`);
}, { passive: false });

// ---------- 8. Excel ----------
// Une feuille « Inventaire » dans l'ordre de l'arbre (nom décalé selon la profondeur),
// photo dans la 1re colonne. ID et « Dans (ID) » à la fin servent au réimport exact.
const COLONNES = [
  { header: "", key: "_photo", width: 5 },
  { header: "Nom", key: "nom", width: 30 },
  { header: "Type", key: "type", width: 9 },
  { header: "Sert à", key: "sertA", width: 24 },
  { header: "Quantité", key: "quantite", width: 9, centre: true },
  { header: "État", key: "etat", width: 11 },
  { header: "Mobile", key: "mobile", width: 8, centre: true },
  { header: "Couleur", key: "couleur", width: 10 },
  { header: "Icône", key: "ic", width: 14 },
  { header: "Emplacement", key: "chemin", width: 38 },
  { header: "Tags", key: "tags", width: 18 },
  { header: "Note", key: "note", width: 30 },
  { header: "Acheté le", key: "achete", width: 11 },
  { header: "Garantie", key: "garantie", width: 11 },
  { header: "Prix", key: "prix", width: 9 },
  { header: "Déplacé le", key: "deplace", width: 12 },
  { header: "Principal", key: "principal", width: 9, centre: true },
  { header: "Ordre", key: "ordre", width: 7, centre: true },
  { header: "Anciens endroits", key: "historique", width: 30 },
  { header: "ID", key: "id", width: 12 },
  { header: "Dans (ID)", key: "parent", width: 12 }
];
const COLONNES_ARCHIVE = [
  ...COLONNES.slice(0, 5),
  { header: "Raison", key: "raison", width: 9 },
  { header: "Sorti le", key: "sorti", width: 11 },
  { header: "Ancien endroit", key: "de", width: 38 },
  ...COLONNES.slice(10, 15),
  { header: "ID", key: "id", width: 12 },
  { header: "Dans (ID)", key: "parent", width: 12 },
  { header: "Avec (ID)", key: "avec", width: 12 }
];
const iso = ms => new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 10);
function ligneXL(e) {
  const der = e.historique[e.historique.length - 1];
  return { nom: e.nom, type: TYPES[e.type].nom, sertA: e.sertA, quantite: e.quantite ?? "", etat: statutDe(e.etat)?.nom || "", mobile: e.mobile ? "Oui" : "", couleur: e.couleur, ic: ICONES_CHOIX[e.ic] || "",
    chemin: cheminTexte(e), tags: e.tags.join(", "), note: e.note, achete: e.achat?.date || "", garantie: e.achat?.garantie || "",
    prix: e.achat?.prix ?? "", deplace: der ? dateCourte(der.le) : "", id: e.id, parent: e.parent, _image: e.photo || undefined,
    principal: e.principal ? "Oui" : "", ordre: e.ordre ?? "", historique: e.historique.length ? JSON.stringify(e.historique) : "",
    raison: e.archive ? RAISONS[e.archive.raison] : "", sorti: e.archive ? iso(e.archive.le) : "", de: e.archive?.de || "", avec: e.archive?.avec || "" };
}
// Appelé par Réglages › Données (et le rappel de sauvegarde) : true si le fichier est parti
async function exporterExcel() {
  try {
    const ExcelJS = await chargerExcelJS();
    const wb = new ExcelJS.Workbook();
    const lignes = [], profs = [];
    const parcourir = (pid, prof) => enfants(pid).forEach(e => {
      lignes.push(ligneXL(e));
      profs.push({ prof, gras: estContenant(e) });
      parcourir(e.id, prof + 1);
    });
    parcourir("", 0);
    const ws = ajouterFeuille(wb, "Inventaire", COLONNES, lignes, { hauteur: 21, figer: 2 });
    profs.forEach((p, i) => {
      const c = ws.getRow(i + 2).getCell(2);
      c.alignment = { ...c.alignment, indent: Math.min(p.prof, 15) };
      if (p.gras) c.font = { bold: true };
    });
    // Archive : ce qui est sorti de l'inventaire, le plus récent d'abord (contenu juste sous son contenant)
    const sortis = [...elements.values()].filter(e => e.archive && !e.archive.avec).sort((a, b) => b.archive.le - a.archive.le)
      .flatMap(e => [e, ...[...elements.values()].filter(x => x.archive?.avec === e.id)]);
    if (sortis.length) ajouterFeuille(wb, "Archive", COLONNES_ARCHIVE, sortis.map(ligneXL), { hauteur: 21, figer: 2 });
    // Plans : un onglet à part, le plan en texte (JSON) pour pouvoir le réimporter tel quel
    const plans = [...elements.values()].filter(e => !planVide(e.plan) || e.vue);
    if (plans.length) ajouterFeuille(wb, "Plans", [
      { header: "Nom", key: "nom", width: 24 }, { header: "ID", key: "id", width: 12 },
      { header: "Plan", key: "plan", width: 40 }, { header: "Vue de face", key: "vue", width: 40 }
    ], plans.map(e => ({ nom: e.nom, id: e.id, plan: planVide(e.plan) ? "" : JSON.stringify(e.plan), vue: e.vue ? JSON.stringify(e.vue) : "" })), { hauteur: 21 });
    // Statuts (avec leur ID : les éléments y renvoient) et couleurs des tags
    ajouterFeuille(wb, "Statuts et tags", [
      { header: "Sorte", key: "sorte", width: 9 }, { header: "Nom", key: "nom", width: 26 },
      { header: "Couleur", key: "couleur", width: 12 }, { header: "ID", key: "id", width: 12 }
    ], [...donnees.statuts.map(s => ({ sorte: "Statut", nom: s.nom, couleur: s.couleur, id: s.id })),
      ...Object.entries(donnees.tagsCouleurs).sort(([a], [b]) => a.localeCompare(b, "fr")).map(([t, c]) => ({ sorte: "Tag", nom: t, couleur: c, id: "" })),
      ...donnees.iconesCachees.groupes.map(g => ({ sorte: "Groupe d'icônes caché", nom: g, couleur: "", id: "" })),
      ...donnees.iconesCachees.icones.map(k => ({ sorte: "Icône cachée", nom: ICONES_CHOIX[k] || k, couleur: "", id: k }))], { hauteur: 21 });
    await telechargerClasseur(wb, NOM_APPLI);
    return true;
  } catch (err) { afficherToast("Export impossible : " + err.message, null); return false; }
}

$("fichier-import").addEventListener("change", async ev => {
  const f = ev.target.files[0];
  ev.target.value = "";
  if (!f) return;
  try {
    const wb = await lireClasseur(f);
    const plans = new Map();
    const vues = new Map();
    const lireJSON = c => { try { const t = String(c.text || "").trim(); return t ? JSON.parse(t) : null; } catch (e) { return null; } };   // illisible : ignoré
    wb.getWorksheet("Plans")?.eachRow((rang, n) => {
      if (n === 1) return;
      const id = String(rang.getCell(2).text).trim();
      plans.set(id, lireJSON(rang.getCell(3)));
      vues.set(id, lireJSON(rang.getCell(4)));   // ancienne « Façade » en colonnes : ignorée par normaliserVue
    });
    const typeDe = t => ORDRE_TYPES.find(k => simplifier(TYPES[k].nom) === simplifier(t) || k === simplifier(t)) || "objet";
    const cleDe = (table, t) => Object.keys(table).find(k => simplifier(table[k]) === simplifier(t) || k === simplifier(t)) || "";
    // Statuts et couleurs des tags (onglet absent = fichier ancien : on garde ceux de l'appli)
    const ongletSt = wb.getWorksheet("Statuts et tags");
    let statutsLus = null; const tagsLus = {}, cachesLus = { groupes: [], icones: [] };
    ongletSt?.eachRow((rang, n) => {
      if (n === 1) return;
      const [sorte, nom, couleur, id] = [1, 2, 3, 4].map(i => String(rang.getCell(i).text ?? "").trim());
      if (!nom) return;
      if (simplifier(sorte) === "tag") tagsLus[nom.replace(/^#+/, "")] = simplifier(couleur);
      else if (simplifier(sorte).startsWith("groupe")) cachesLus.groupes.push(nom);
      else if (simplifier(sorte).startsWith("icone")) cachesLus.icones.push(id || cleDe(ICONES_CHOIX, nom));
      else (statutsLus ||= []).push({ id: id || nouvelId(), nom, couleur: simplifier(couleur) });
    });
    const statutsImport = statutsLus ? normaliserDonnees({ statuts: statutsLus }).statuts : donnees.statuts;
    const tableEtats = Object.fromEntries(statutsImport.filter(s => s.id !== "mobile").map(s => [s.id, s.nom]));
    const historiqueDe = t => { try { const h = JSON.parse(t); return Array.isArray(h) ? h : null; } catch (e) { return null; } };
    // Lit une feuille (Inventaire ou Archive) : colonnes reconnues par leur titre
    const lus = [];
    const lireOnglet = (ws, archive) => {
      if (!ws) return;
      const images = imagesParLigne(wb, ws), cols = {};
      ws.getRow(1).eachCell((c, i) => { cols[simplifier(c.text)] = i; });
      const lire = (rang, nom) => cols[nom] ? String(rang.getCell(cols[nom]).text ?? "").trim() : "";
      ws.eachRow((rang, n) => {
        if (n === 1) return;
        const nom = lire(rang, "nom");
        if (!nom) return;
        const sorti = Date.parse(lire(rang, "sorti le"));
        lus.push({ id: lire(rang, "id") || nouvelId(), nom, type: typeDe(lire(rang, "type")), parentId: lire(rang, "dans (id)"),
          chemin: archive ? "" : lire(rang, "emplacement"), tags: lire(rang, "tags").split(",").map(t => t.trim()).filter(Boolean),
          note: lire(rang, "note"), sertA: lire(rang, "sert a"), photo: images.get(n) || "", quantite: lire(rang, "quantite"), etat: cleDe(tableEtats, lire(rang, "etat")),
          principal: cols.principal ? /^(oui|x|1|vrai)$/i.test(lire(rang, "principal")) : undefined, ordre: cols.ordre ? lire(rang, "ordre") || null : undefined, historique: historiqueDe(lire(rang, "anciens endroits")),
          mobile: /^(oui|x|1|vrai)$/i.test(lire(rang, "mobile")),
          couleur: simplifier(lire(rang, "couleur")), ic: cleDe(ICONES_CHOIX, lire(rang, "icone")),
          achat: { date: lire(rang, "achete le"), garantie: lire(rang, "garantie"), prix: lire(rang, "prix").replace(",", ".") || null },
          archive: archive ? { raison: cleDe(RAISONS, lire(rang, "raison")) || "autre", le: Number.isFinite(sorti) ? sorti : Date.now(),
            de: lire(rang, "ancien endroit"), avec: lire(rang, "avec (id)") } : null });
      });
    };
    lireOnglet(wb.getWorksheet("Inventaire") || wb.worksheets[0], false);
    lireOnglet(wb.getWorksheet("Archive"), true);
    if (!lus.length) { afficherToast("Rien à importer", null); return; }
    if (!peutEcrire()) return;
    // Sans « Dans (ID) » (fichier fait à la main) : on retrouve le parent par son chemin « A › B › C »
    const ids = new Set(lus.map(l => l.id));
    const parChemin = new Map();
    lus.forEach(l => parChemin.set(simplifier([l.chemin, l.nom].filter(Boolean).join(" › ")), l.id));
    lus.forEach(l => {
      if (!ids.has(l.parentId)) l.parentId = l.chemin ? (parChemin.get(simplifier(l.chemin)) || "") : "";
    });
    if (!confirm(`Remplacer tout l'inventaire par les ${lus.length} éléments du fichier ?`)) return;
    const anciens = [...elements.keys()].filter(id => !ids.has(id));
    const avant = new Map(elements);
    if (ongletSt) { donnees.statuts = statutsImport; donnees.tagsCouleurs = normaliserDonnees({ tagsCouleurs: tagsLus }).tagsCouleurs; donnees.iconesCachees = normaliserDonnees({ iconesCachees: cachesLus }).iconesCachees; sauverDonnees(); }
    effacer(anciens);
    // Gardés depuis l'appli quand le fichier ne les a pas (ancien fichier) ; date de création et photo de facture : toujours
    ecrire(lus.map(l => normaliser(l.id, { ...l, parent: l.parentId, plan: plans.get(l.id), vue: vues.get(l.id),
      principal: l.principal ?? avant.get(l.id)?.principal, ordre: l.ordre === undefined ? avant.get(l.id)?.ordre : l.ordre,
      achat: { ...l.achat, facture: avant.get(l.id)?.achat?.facture || "" },
      historique: l.historique || avant.get(l.id)?.historique || [], cree: avant.get(l.id)?.cree || Date.now() })));
    afficherToast(`${lus.length} éléments importés`, null);
    remplacer("");
  } catch (err) { afficherToast("Import impossible : " + err.message, null); }
});
function imagesParLigne(wb, ws) {
  const m = new Map();
  ws.getImages().forEach(im => {
    const f = wb.getImage(Number(im.imageId));
    if (!f || !f.buffer || !/png|jpe?g|gif/i.test(f.extension || "")) return;
    const o = new Uint8Array(f.buffer); let s = "";
    for (let i = 0; i < o.length; i += 0x8000) s += String.fromCharCode.apply(null, o.subarray(i, i + 0x8000));
    m.set(Math.round(im.range.tl.nativeRow ?? im.range.tl.row) + 1, `data:image/${/jpe?g/i.test(f.extension) ? "jpeg" : f.extension};base64,` + btoa(s));
  });
  return m;
}

// ---------- 9. Démarrage ----------
let rechargerApres = false;
if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  }).catch(() => {});
  // Nouvelle version : rechargement une fois (pas à la 1re installation, ni fenêtre ouverte)
  const avaitUneVersion = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!avaitUneVersion || rechargerApres) return;
    rechargerApres = true;
    if ($("voile").hidden) location.reload();
  });
  new MutationObserver(() => { if (rechargerApres && $("voile").hidden) location.reload(); })
    .observe($("voile"), { attributes: true, attributeFilter: ["hidden"] });
}

if (MODE_DEMO) demarrerDemo(); else demarrerFirebase();
