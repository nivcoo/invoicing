# @nivcoo/invoicing

Le module émet des factures et des avoirs pour les ventes de biens, de services ou les deux. Il conserve les PDF et les données de chaque pièce dans un registre SQL et fournit un journal mensuel CSV.

Les deux profils acceptent l’euro. Un émetteur bulgare peut aussi facturer en dollars américains ou en livres sterling avec un seul taux de TVA par pièce. Utiliser `eur`, `usd` ou `gbp` et saisir les montants dans la devise facturée. Pour une vente en devise étrangère, le registre fige le cours de référence de la BCE à l’exigibilité et les montants HT et TVA en euros. Un avoir reprend le cours de la facture initiale. En cas d’indisponibilité du cours, l’émission s’interrompt avant la numérotation.

Pour la Bulgarie, programmer `collectEuroPublication(db, nowSeconds)` après 17 h à Sofia avec des reprises le jour même. Le module archive ensemble l’heure et les cours USD et GBP du [bulletin de la BCE](https://www.ecb.europa.eu/press/html/mid.en.html). Cette archive permet de traiter les notifications tardives après la sortie du bulletin du flux RSS. Pendant la période de fixation du cours, l’émission en devise attend la publication pour départager les deux dates. Relancer l’émission avec la même référence de vente.

L’application peut émettre les documents directement depuis ses commandes, quel que soit le moyen de paiement. L’[adaptateur Stripe](#adaptateur-stripe-facultatif) est facultatif. L’application reste responsable des paiements, des remboursements, du choix du régime fiscal, des autorisations et des notifications.

## Installation

Le paquet fournit des modules ES et leurs types TypeScript. Les exemples utilisent Node.js 26.

```sh
npm install @nivcoo/invoicing
```

## Registre et archive

**Une série, un seul registre.** Valider la série avec la comptabilité et centraliser l’émission des produits qui la partagent. Séparer les bases et les archives de test et de production.

Appliquer `await invoiceSchema(firstNumber, country, numbering)` une seule fois sur une base neuve. Le pays est celui de l’émetteur. Conserver les mêmes valeurs dans la configuration. Les déclencheurs SQL protègent la chronologie, la continuité et la référence à la pièce d’origine. Ils interdisent de modifier ou de supprimer les documents émis. Les avoirs et les factures se suivent dans la même série.

### Numérotation selon le pays

- [Bulgarie](https://nra.bg/wps/wcm/connect/agency/site/taxes/dds-v-balgariya/fakturirane) · Dix chiffres, sans préfixe. Par défaut, `invoiceSchema(3000000001)` et `filesystemArchive(directory)` utilisent ce profil. Le module réserve le premier chiffre à l’application et bloque la série avant de passer à la tranche suivante. Le compteur initial `1` donne `0000000001`.
- [France](https://entreprendre.service-public.gouv.fr/vosdroits/F23208?lang=fr) · La séquence doit être unique, continue et chronologique. La bibliothèque propose un compteur simple ou un préfixe fixe et des zéros initiaux. Elle accepte un préfixe de 1 à 16 lettres majuscules ASCII ou chiffres, avec des tirets entre groupes, et un compteur positif de 1 à 10 chiffres. Ce sont des choix de format de la bibliothèque. Elle ne réinitialise pas le compteur en janvier.

Pour une société française, utiliser par exemple les paramètres suivants avec son propre registre, son profil vendeur et les conditions françaises.

```ts
const firstNumber = 1;
const numbering = { prefix: "VEL", minDigits: 6 };
sqlite.exec(await invoiceSchema(firstNumber, "FR", numbering));
const options = { firstNumber, numbering, archive: filesystemArchive("./velune-test", "FR") };
// Reporter ...options dans la configuration Invoicing. Première facture VEL-000001, puis VEL-000002.
```

`isInvoiceNumber(country, value)` contrôle la forme. `invoiceSeries(country, firstNumber, numbering).parse(value)` vérifie aussi la correspondance exacte avec la série. Seul le registre peut garantir qu’aucun numéro ne manque ou n’est réutilisé. Le rendu isolé avec `renderDocument` ne réserve aucun numéro.

## Émettre une facture et un avoir sans Stripe

Enregistrer cet exemple dans `exemple.mts`. Avec Node 26, lancer `node exemple.mts --init` une seule fois dans un dossier de test privé. Relancer ensuite `node exemple.mts` pour vérifier que les mêmes références rendent les mêmes documents. L’émetteur, l’acheteur et les opérations sont fictifs.

```ts
import { DatabaseSync } from "node:sqlite";
import {
  documentFormat, invoiceTotals, issueCredit, issueInvoice, languageFor, priceLine,
  type Invoicing,
} from "@nivcoo/invoicing";
import { pdfAssets } from "@nivcoo/invoicing/assets";
import { filesystemArchive } from "@nivcoo/invoicing/filesystem";
import { invoiceSchema } from "@nivcoo/invoicing/schema";
import { sqliteDatabase } from "@nivcoo/invoicing/sqlite";

const firstNumber = 3000000001;
const sqlite = new DatabaseSync("test.sqlite");
if (process.argv.includes("--init")) sqlite.exec(await invoiceSchema(firstNumber));
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="15"/></svg>';
const assets = await pdfAssets(svg, ["fr", "en"]);
const config: Invoicing = {
  test: true, firstNumber, db: sqliteDatabase(sqlite), provider: "boutique",
  archive: filesystemArchive("./archives-test"),
  seller: {
    name: "Exemple Ltd", address: "1 Test St, Sofia, Bulgarie", country: "BG",
    registration: "000000000", vatId: "BG000000000",
  },
  brand: { ...assets, name: "Exemple", footer: "exemple.test" },
  format: documentFormat("BG", { language: languageFor("BG", "fr-FR"), accent: "#165899" }),
  async notify(_account, number) {
    console.log("Document disponible", number);
  },
};

const account = { id: "client-42", owner_user_id: "utilisateur-7" };
const taxPoint = Date.parse("2026-03-10T12:00:00Z") / 1000;
const lines = [
  priceLine({
    kind: "goods", description: "Carnet A5", quantity: 2, unit: "pièce",
    unitGross: 1200, discountGross: 240, rate: 20,
  }),
  priceLine({
    kind: "services", description: "Personnalisation", quantity: 1, unitNet: 500, rate: 20,
  }),
];
const invoice = await issueInvoice(config, account, "vente-42", "commande-42", {
  currency: "eur", taxReason: "standard", taxPoint, lines, ...invoiceTotals(lines),
  customer: {
    name: "Client Exemple", address: "2 Test St, Sofia, Bulgarie", country: "BG",
    registration: null, vatId: null,
  },
});
const credit = await issueCredit(config, account, "retour-7", "commande-42", invoice, {
  source: "avoir-7", reason: "Retour d’un carnet", taxPoint: taxPoint + 86400,
  amount: 1080, allocations: [{ line: 0, quantity: 1, amount: 1080 }],
});
console.log(invoice.number, invoice.gross, credit.number, credit.gross);
sqlite.close();
```

Les deux carnets coûtent 24,00 € TTC avant la remise de 2,40 €. La personnalisation ajoute 5,00 € HT. La facture totalise **23,00 € HT, 4,60 € de TVA et 27,60 € TTC**. Le retour d’un carnet produit un avoir de **−10,80 € TTC**, dont −1,80 € de TVA. L’application effectue le remboursement séparément.

### Prix, remises et dates

- `priceLine` accepte une quantité entière positive, une description, une catégorie `goods` ou `services` et un taux en pourcentage avec deux décimales au plus, par exemple `5.5`. Préciser l’unité de mesure dans `unit` si nécessaire. Les prix, les remises et les totaux sont des centimes entiers et doivent rester dans la plage des entiers sûrs de JavaScript.
- Choisir `unitNet` et éventuellement `discountNet` pour les prix HT, ou `unitGross` et `discountGross` pour les prix TTC. La remise porte sur la ligne entière. Elle ne peut pas dépasser le prix multiplié par la quantité.
- Le calcul arrondit la TVA au centime le plus proche après remise, le demi-centime vers le haut. En TTC, la remise HT correspond à la différence des bases HT avant et après remise. `invoiceTotals(lines)` additionne les montants arrondis des lignes et renvoie `{ net, vat, gross }`. Une facture doit avoir un total TTC positif.
- Fournir les dates en secondes Unix. `taxPoint` indique la date du fait générateur. Les champs facultatifs `start` et `end` délimitent la période de la ligne, fin exclue. Le registre attribue la date d’émission.

### Avoirs partiels ou complets

Fournir la référence de la vente d’origine et une nouvelle `source` stable par avoir. `amount` est le montant TTC positif à créditer. Le registre relit la facture originale et les avoirs antérieurs, puis émet les montants négatifs. Pour retrouver la facture de l’exemple, appeler `existingDocument(config, account, "commande-42", "commande-42")`.

- Pour un retour, préciser `allocations` avec l’indice de chaque ligne à partir de zéro, le montant TTC et la quantité retournée. Le montant doit correspondre à la part des unités rendues dans le solde de la ligne. Pour une réduction de prix, omettre `quantity`.
- Chaque indice apparaît une seule fois et la somme des allocations doit correspondre à `amount`. Ventiler tout avoir partiel dès que les lignes ont des catégories, des taux ou des fondements fiscaux différents. Après une réduction globale non ventilée sur plusieurs lignes, la ventilation d’un avoir ultérieur est refusée.
- Pour solder la facture, passer le TTC restant et omettre `allocations`. Le dernier avoir reprend les reliquats d’arrondi. Si le système de paiement fournit une TVA à créditer, passer sa valeur en centimes dans `vat` pour la comparer au calcul, avec `0` en l’absence de TVA. Le registre refuse un avoir supérieur au solde ou dont le `taxPoint` précède celui de la facture.

## Reprise et conservation

`provider` identifie le système source. Utiliser une valeur stable, par exemple `boutique`. Dans `issueInvoice(config, account, event, invoice, amounts)`, `event` identifie l’événement et `invoice` la vente. La clé de dédoublonnage associe `provider` à la référence de vente ou à la `source` de l’avoir. Réserver des références distinctes aux deux types de pièces. Une nouvelle tentative reprend le document enregistré. Corriger une vente au moyen d’un avoir.

Le registre conserve le PDF et son SHA-256. **L’archive est obligatoire en production** (`test: false`). `filesystemArchive` crée `<numéro>.pdf` sans écrasement dans un répertoire privé sur un volume acceptant les liens physiques. Une nouvelle tentative réussit uniquement si les octets correspondent.

Le registre écrit la pièce avant de l’archiver et d’appeler `notify(account, number, document)`. En production, vérifier le titulaire et ses préférences, puis mettre la notification en file durable avec une clé unique par pièce. Lever une erreur en cas d’échec et rejouer la même opération. Sauvegarder le registre et l’archive, puis comparer les empreintes des documents avant de reprendre l’émission après restauration.

### Cloudflare D1 et R2

Passer directement D1 à `db` et appliquer le SQL via une migration. Préparer les ressources PDF à la compilation avec `buildPdfAssets(svg, target, languages)` depuis `@nivcoo/invoicing/assets`. Garder les imports disque et SQLite hors du Worker.

Pour R2, implémenter `FiscalArchive.store(number, pdf, sha256)` avec un `put` conditionnel (`onlyIf: { etagDoesNotMatch: "*" }`). Si la clé existe, relire les octets, vérifier leur SHA-256 et lever une erreur en cas de conflit. Protéger les copies des suppressions automatiques.

## TVA et mentions

L’application détermine le traitement fiscal et les taux de chaque vente. Faire valider leur éligibilité et les mentions applicables par la comptabilité. Le module ne dépose aucune déclaration de TVA et n’inscrit personne à l’OSS. Les profils d’émetteur disponibles sont la Bulgarie et la France. Le numéro de TVA du vendeur est obligatoire sauf pour `franchise` et `exempt`.

| `taxReason` | Contrôles lors de l’émission directe |
| --- | --- |
| `standard` | Le profil BG accepte 20 % et 9 %. Le profil FR accepte 20 %, 10 %, 5,5 % et 2,1 % pour un acheteur en France. Le PDF ventile les bases et la TVA par taux. Une ligne à 0 % exige son propre `taxBasis`. |
| `franchise` | Émetteur et acheteur français, lignes sans TVA. Le numéro de TVA du vendeur est facultatif. Le module ajoute la mention de franchise. |
| `exempt`, `zero_rate` | Lignes à taux nul et fondement légal explicite dans `taxBasis` au niveau de la pièce. |
| `reverse_charge`, `outside_eu` | Lignes sans TVA. Renseigner le fondement légal dans `taxBasis`. Pour les prestations seules du profil BG, le module fournit la référence. L’autoliquidation exige le numéro de TVA de l’acheteur. |

### Services numériques vendus par un émetteur bulgare aux particuliers des autres pays de l’UE

Pour une opération éligible, enregistrer dans `FiscalAmounts.euConsumerVat` le régime et le pays d’imposition au fait générateur. Le régime `small_seller` exige `country: "BG"` et 20 %. Avec `oss`, indiquer le pays du client et le taux local applicable vérifié par le fournisseur de calcul fiscal. Les avoirs reprennent le régime, le pays et les taux de la vente d’origine.

Le [seuil européen de 10 000 € HT](https://vat-one-stop-shop.ec.europa.eu/one-stop-shop_en) concerne les ventes transfrontalières éligibles de toute l’entreprise sur l’année civile en cours et la précédente, chacune appréciée séparément. Vérifier les conditions avec la comptabilité avant de choisir le régime. Un relevé limité à une application ne suffit pas pour décider du lieu de taxation.

### Mentions françaises

Renseigner `frenchTerms(account, invoice, amounts)` dans la configuration FR. La fonction renvoie les `FrenchTerms` de la vente. Les avoirs reprennent les conditions enregistrées. Les valeurs libres, notamment les conditions commerciales, sont imprimées dans la langue fournie.

| Cas | Données à fournir |
| --- | --- |
| Société commerciale par défaut | Renseigner le SIREN dans `seller.registration`, la forme juridique dans `legalForm`, le capital en centimes dans `shareCapitalCents` et la ville du RCS dans `registryCity`. |
| Entrepreneur individuel | Fournir le nom, le SIREN, `enterpriseType: "individual"` et `legalForm: "EI"` ou `"Entrepreneur individuel"`. Omettre le capital. Indiquer la ville du RCS si applicable. |
| Acheteur professionnel | Indiquer `customerType: "business"` et `latePaymentRate`. Pour une entreprise française, renseigner le SIREN dans `customer.registration` ou `customerSiren`. Le module vérifie sa cohérence avec le numéro de TVA français fourni et ajoute l’indemnité forfaitaire de recouvrement. |
| Particulier | Indiquer `customerType: "individual"` et laisser `customer.registration` et `customer.vatId` à `null`. |
| Paiement et commande | Indiquer `dueAt`, `earlyPaymentDiscount` et le booléen `vatOnDebits`. Renseigner `purchaseOrder` si le client a émis un bon de commande. Les adresses de facturation distinctes vont dans `customerBillingAddress` et `sellerBillingAddress`. |
| Biens, services ou vente mixte | La catégorie est déduite des lignes. Renseigner `serviceAt` pour la date de livraison, de prestation ou d’opération. Pour les biens, indiquer `deliveryAddress` si la livraison diffère de la facturation. Une facture de services seuls refuse ce champ. L’option sur les débits s’affiche pour les services et les ventes mixtes taxables si elle est activée. |

Ajouter dans `mentions` les précisions propres au secteur ou au produit, notamment les [garanties applicables à certains biens vendus aux particuliers](https://www.economie.gouv.fr/entreprises/gerer-son-entreprise-au-quotidien/gerer-sa-comptabilite-et-ses-demarches/mentions-obligatoires-dune-facture-tout-savoir). Lorsque la réforme française s’applique, prévoir aussi la [transmission par une plateforme agréée](https://www.impots.gouv.fr/professionnel/questions/dans-le-cadre-de-la-reforme-de-la-facturation-electronique-comment-devrais). Le module produit le PDF et le journal, sans transmission réglementaire.

## Présentation et accès

La langue de l’émetteur figure en premier. `languageFor(country, préférence)` sélectionne la traduction parmi les 20 langues de `translationLanguages`, par exemple `bg-fr`, `fr-en` ou `fr` seul. `documentFormat` accepte `pageSize` (`A4` ou `Letter`), `dateFormat` (`dmy` ou `iso`) et cinq couleurs `#RRGGBB` pour `accent`, `ink`, `muted`, `rule` et `paper`. Le format est fixé à l’émission et repris sur l’avoir.

`pdfAssets(svg, languages?: string[])` renvoie `fonts`, `scripts` et `wordmark` pour `FiscalBrand`. Le logo est un PNG en base64, avec `logoWidth` de 1 à 180 et `logoHeight` de 1 à 34 points. Les polices Noto incluses sont limitées aux caractères des traductions. Pour les noms et adresses libres, fournir au besoin une police plus complète dans `scripts`.

Pour `fiscalHistory(config, accountId, cursor?)`, `fiscalInvoiceNumber(config, accountId, invoiceRef)` et `readDocumentPdf(config, accountId, number)`, déduire le compte de la session autorisée. La recherche par référence tient compte du prestataire. L’historique couvre tous les prestataires du compte. Servir les PDF en privé sans mise en cache.

Réserver `salesJournalCsv(config, "2026-09")` aux personnes autorisées à consulter toutes les ventes. Le mois est celui de l’émission à Paris ou Sofia selon le vendeur. La fonction renvoie un flux CSV en UTF-8 séparé par des points-virgules, ou `null` si le mois est invalide. Pour totaliser plusieurs devises, additionner les colonnes `net_eur`, `vat_eur` et `gross_eur`. Les colonnes `ecb_date` et `units_per_eur` précisent la date et le cours retenus pour chaque pièce en devise étrangère.

Avec les mêmes droits, `euVatQuarterCsv(config, "2026-Q3")` regroupe les services portant `euConsumerVat` par régime, pays du client, pays de taxation et taux. Le trimestre suit le fait générateur à Sofia. Les avoirs figurent en négatif au trimestre de correction avec le trimestre de la vente initiale. Les pièces annulées sont exclues. Pour les ventes OSS en devise étrangère, attendre le cours de la BCE du dernier jour du trimestre de vente ou la première publication suivante. Les ventes `small_seller` conservent les montants en euros des pièces. Rapprocher ce relevé des autres canaux de vente avant déclaration.

Chaque taux de TVA a sa propre ligne dans le CSV. Additionner les lignes d’une pièce pour retrouver ses totaux. Importer les numéros comme du texte pour conserver les zéros initiaux.

## Adaptateur Stripe facultatif

Le sous-module `@nivcoo/invoicing/stripe` est livré avec le paquet. Installer le SDK Stripe uniquement pour cette intégration.

```sh
npm install stripe@23.2.0
```

Appliquer une fois `stripeSchema()` après le schéma principal pour créer les curseurs de rapprochement. L’extrait suivant réutilise la connexion SQLite ouverte et la configuration de l’exemple. Exécuter l’installation du schéma dans une migration.

```ts
import { stripeSchema } from "@nivcoo/invoicing/schema";
import type { StripeInvoicing } from "@nivcoo/invoicing/stripe";

sqlite.exec(await stripeSchema());
const prices = new Map([["price_exemple", "eur"]]);
const stripeConfig: StripeInvoicing = {
  ...config, provider: "stripe",
  acceptsPrices: async (ids, currency) => ids.every((id) => prices.get(id) === currency),
};
```

L’adaptateur cible les abonnements de services aux prix TTC avec Stripe Billing et Stripe Tax. Il contrôle le taux national de 20 % pour la Bulgarie et la France métropolitaine. Pour un émetteur bulgare, il traite aussi l’autoliquidation européenne avec numéro vérifié et certaines prestations hors UE. Pour des biens ou des taux réduits, utiliser l’API directe après validation fiscale.

Pour les particuliers des autres pays de l’UE, omettre `euConsumerVat` laisse les ventes en revue. Pour activer le [régime national des petits vendeurs](https://docs.stripe.com/tax/supported-countries/european-union#eu-businesses-domestic-registration-small-sellers), configurer Stripe Tax et passer `euConsumerVat: { ossFrom: null }`. Après confirmation de l’inscription à l’OSS, coordonner le changement dans Stripe Tax et remplacer `null` par l’instant d’effet en secondes Unix. Vérifier d’abord la lecture API des taux de taxe avec la clé de chaque environnement. Une pièce antérieure rejouée conserve le traitement applicable à son fait générateur. Une incohérence avec le calcul Stripe suspend l’émission de la pièce pour vérification.

1. Vérifier la signature, le compte Stripe et le mode de chaque webhook. Enregistrer l’événement une seule fois, retrouver le compte local avec son `stripe_customer` et relire l’objet Stripe. `acceptsPrices(ids, currency)` doit reconnaître tous les prix dans la devise facturée.
2. Importer les fonctions depuis `@nivcoo/invoicing/stripe`. Appeler `fiscalInvoice` pour les factures finalisées, payées, annulées ou irrécouvrables, `refundDocuments` pour les remboursements et `stripeCredit` pour les événements de `creditEvents`. Vérifier les liens entre paiement, débit, facture et abonnement avant de transmettre un remboursement. Un remboursement et son avoir Stripe lié partagent la même référence.
3. Programmer `reconcileFiscalPage(stripeConfig, client, enqueue)` pour retrouver les opérations manquantes depuis l’installation du schéma Stripe. `client` est une fonction qui renvoie le client Stripe. La file doit accepter les doublons sans répéter le traitement et signaler les échecs pour préserver le curseur.
