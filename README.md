# @nivcoo/invoicing

Le module émet des factures et des avoirs pour les ventes de biens, de services ou les deux. Il conserve les PDF et les données de chaque pièce dans un registre SQL et fournit un journal mensuel CSV. Le même moteur sert [Laravel](#laravel), [Node.js](#émettre-une-facture-et-un-avoir-sans-stripe), [Cloudflare Workers](#cloudflare-d1-et-r2) et la [ligne de commande](#ligne-de-commande). Un [module de calcul](#react-et-navigateur) fonctionne aussi dans le navigateur.

Les deux profils acceptent l’euro. Un émetteur bulgare peut aussi facturer en dollars américains ou en livres sterling avec un seul taux de TVA par pièce. Utiliser `eur`, `usd` ou `gbp` et saisir les montants dans la devise facturée. Pour une vente en devise étrangère, le registre fige le cours de référence de la BCE à l’exigibilité et les montants HT et TVA en euros. Un avoir reprend le cours de la facture initiale. En cas d’indisponibilité du cours, l’émission s’interrompt avant la numérotation.

Pour la Bulgarie, programmer `collectEuroPublication(db, nowSeconds)` après 17 h à Sofia avec des reprises le jour même. Le module archive ensemble l’heure et les cours USD et GBP du [bulletin de la BCE](https://www.ecb.europa.eu/press/html/mid.en.html). Cette archive permet de traiter les notifications tardives après la sortie du bulletin du flux RSS. Pendant la période de fixation du cours, l’émission en devise attend la publication pour départager les deux dates. Relancer l’émission avec la même référence de vente.

L’application peut émettre les documents directement depuis ses commandes, quel que soit le moyen de paiement. L’[adaptateur Stripe](#adaptateur-stripe-facultatif) est facultatif. L’application reste responsable des paiements, des remboursements, du choix du régime fiscal, des autorisations et des notifications.

## Laravel

Installer le paquet dans une application Laravel 12 ou 13 avec son pilote PDO. Prévoir Node.js sur le serveur web et les workers de file d’attente (versions testées 24.14 et 26.13). Composer fournit le moteur compilé, les polices et le pilote JavaScript MySQL. Aucune installation npm ni compilation dans l’application. Si Node est absent du `PATH` du service, définir `INVOICING_NODE` avec le chemin de l’exécutable.

```sh
composer require nivcoo/laravel-invoicing:^3.3
```

Le fournisseur de services charge la configuration et les migrations automatiquement. Pour les personnaliser dans l’application, publier l’un ou les deux fichiers avant la première migration. Conserver le nom de la migration publiée pour éviter une seconde exécution.

```sh
php artisan vendor:publish --tag=invoicing-config
php artisan vendor:publish --tag=invoicing-migrations
```

Ajouter un logo PNG dans `resources/images/invoice-logo.png` ou donner le chemin absolu d’un PNG ou SVG de confiance dans `INVOICING_LOGO`. Exemple de configuration de test dans `.env` avec un vendeur fictif.

```dotenv
INVOICING_TEST=true
INVOICING_PROVIDER=boutique
INVOICING_FIRST_NUMBER=1
INVOICING_SELLER_NAME="Exemple Ltd"
INVOICING_SELLER_ADDRESS="1 Test St, Sofia"
INVOICING_SELLER_COUNTRY=BG
INVOICING_SELLER_REGISTRATION="000000000"
INVOICING_SELLER_VAT_ID=BG000000000
INVOICING_BRAND=Exemple
INVOICING_FOOTER=exemple.test
INVOICING_LANGUAGE=fr
```

La connexion Laravel par défaut convient si elle utilise un fichier SQLite, MySQL ou MariaDB, sans préfixe de tables et avec un seul serveur d’écriture. `INVOICING_CONNECTION` sélectionne une autre connexion déclarée dans `config/database.php`. Les tables métier peuvent partager cette base. En production, choisir un registre neuf, `INVOICING_TEST=false` et un stockage persistant pour `INVOICING_ARCHIVE` (par défaut `storage/app/private/invoices`). Pour un serveur MySQL distant, activer `INVOICING_MYSQL_TLS=true`. Le moteur reprend aussi le certificat CA configuré sur la connexion PDO.

```sh
php artisan migrate
php artisan invoicing:check
```

Lancer l’émission dans un job après validation de la transaction métier (`afterCommit()`). Le moteur utilise sa propre connexion. Injecter `Nivcoo\Invoicing\Invoicing` ou utiliser la façade. Les champs suivent le [contrat des commandes](#ligne-de-commande). Conserver le numéro affiché sous forme de chaîne, zéros initiaux compris.

```php
use Nivcoo\Invoicing\Facades\Invoicing;

$invoice = Invoicing::invoice([
    'accountId' => 42, 'invoiceRef' => 'commande-42', 'eventRef' => 'vente-7',
    'taxPoint' => 1782864000, 'currency' => 'eur', 'taxReason' => 'standard',
    'customer' => ['name' => 'Client Exemple', 'address' => '2 Test St, Sofia', 'country' => 'BG'],
    'lines' => [[
        'kind' => 'services', 'description' => 'Hébergement', 'quantity' => 1,
        'unitGross' => 1200, 'rate' => 20,
    ]],
    'totals' => ['net' => 1000, 'vat' => 200, 'gross' => 1200],
]);
Invoicing::settle(42, 'commande-42', 'paid');
$pdf = Invoicing::pdf(42, $invoice['number']);
$credit = Invoicing::credit([
    'accountId' => 42, 'invoiceRef' => 'commande-42', 'eventRef' => 'remboursement-3',
    'source' => 'avoir-3', 'taxPoint' => 1782950400, 'amount' => 1200, 'reason' => 'Annulation',
]);
```

Dans un contrôleur, déduire le compte de l’utilisateur autorisé puis utiliser `Invoicing::history($accountId)` ou `return Invoicing::download($accountId, $number);`. Pour obtenir les octets par référence de vente, appeler `Invoicing::invoicePdf($accountId, $invoiceRef)`. Les erreurs remontent sous forme de `Nivcoo\Invoicing\InvoicingException`. Rejouer une opération interrompue avec les mêmes références.

Pour ranger les avoirs à part, définir `INVOICING_CREDIT_ARCHIVE` avec le chemin absolu d’un répertoire privé. Sans ce réglage, les avoirs vont dans `INVOICING_ARCHIVE`. La série et le registre restent communs, y compris pendant une émission en lot. Les applications ayant déjà publié la configuration peuvent ajouter les clés `credit_archive` et `receipt_archive` à `config/invoicing.php`. Aucune migration supplémentaire n’est nécessaire.

Pour émettre plusieurs pièces à la suite, `Invoicing::batch()` réutilise le processus Node et sa connexion pendant le traitement. Les appels à `invoice()` et `credit()` restent synchrones. Chaque pièce garde son propre délai `INVOICING_TIMEOUT` et sa propre validation. La fermeture renvoie son résultat ou propage son exception. En cas d’interruption, les pièces déjà émises restent acquises. Reprendre à la première pièce sans confirmation avec les mêmes références.

```php
Invoicing::batch(function () use ($sales) {
    foreach ($sales as $sale) {
        $invoice = Invoicing::invoice($sale);
        echo $invoice['number'], PHP_EOL;
    }
});
```

### Reçus de paiement non fiscaux

Définir `INVOICING_RECEIPT_ARCHIVE` avec le chemin absolu d’un répertoire privé dédié, sur un volume acceptant les liens physiques. L’application contrôle les droits d’accès et associe chaque paiement à un numéro de reçu unique. Le reçu ne prend aucun numéro dans la série fiscale et ne figure pas dans le journal.

```php
$number = Invoicing::receiptNumber('payment-42');
$pdf = Invoicing::paymentReceipt([
    'number' => $number,
    'brand' => 'boutique',
    'paidAt' => 1738071000,
    'gross' => 1200,
    'currency' => 'eur',
    'description' => 'Abonnement mensuel',
    'provider' => 'carte',
    'paymentReference' => 'PAY-42',
]);

$storedPdf = Invoicing::downloadReceipt($number);
```

`receiptNumber()` transforme une référence interne stable en `R-` suivi des 12 premiers caractères hexadécimaux du SHA-256 en majuscules. Vérifier l’unicité en base et fournir un autre numéro en cas de collision. `paymentReference` est une référence facultative imprimée sur le reçu. Ne pas y placer une donnée privée. Indiquer `paidAt` en secondes Unix et `gross` en centimes. Le PDF montre la quantité 1 et le montant payé, sans ventilation de TVA. Il reprend le vendeur, le logo PNG ou SVG et la mise en page de la marque. Utiliser une clé de `brands` ou omettre `brand` avec la marque unique. Les libellés sont en français pour une marque francophone et en anglais sinon.

Les deux méthodes renvoient les octets du PDF. Le premier exemplaire reste dans l’archive sous le nom `<numéro>.pdf`. Tout nouvel appel avec ce numéro renvoie cet exemplaire, même si les données changent. `downloadReceipt()` échoue si le PDF manque. Le rendu peut s’exécuter pendant une transaction de l’application, avec un processus Node dédié aux reçus dans `batch()`. Il ne consulte pas le registre. Si la transaction est annulée, le PDF reste dans l’archive. Reprendre avec le même numéro.

Pour fournir son propre PDF, appeler `Invoicing::receipt('R-000042', fn (): string => $renderer->output())`. En cas d’appels simultanés, le rendu peut s’exécuter plusieurs fois. Il doit donc rester sans effet de bord. Le numéro commence par une lettre ou un chiffre ASCII. Il accepte ensuite lettres et chiffres ASCII, tirets et traits de soulignement, dans la limite de 128 caractères. Éviter les noms de périphériques Windows et les références qui diffèrent uniquement par la casse. Un PDF incomplet ou illisible provoque une `InvoicingException`. Restaurer alors le fichier depuis une sauvegarde vérifiée.

### Consultation et exports fiscaux

Le modèle Eloquent `Nivcoo\Invoicing\Models\FiscalDocument` permet la consultation en lecture seule. La clé SQL `number` est la position dans la série. Le numéro imprimé figure dans `snapshot['number']`. Pour les listes, sélectionner uniquement les colonnes utiles afin d’éviter la lecture des PDF.

```php
use Nivcoo\Invoicing\Models\FiscalDocument;

$invoices = FiscalDocument::forAccount($accountId)->invoices()
    ->latest('number')->paginate(20, ['number', 'invoice_ref', 'issued_at', 'gross', 'currency']);
```

`creditNotes()` filtre les avoirs. Les relations `original` et `credits` relient les pièces. Réserver les exports à la comptabilité.

```sh
php artisan invoicing:journal 2026-09 > ventes.csv
php artisan invoicing:vat 2026-Q3 > tva.csv
php artisan invoicing:collect-rates
```

### Collecte et reprise des cours BCE

Avec `INVOICING_SELLER_COUNTRY=BG`, le paquet programme automatiquement la collecte à chaque heure pleine de 17 h à 22 h à Sofia. Lancer `php artisan schedule:run` chaque minute et retirer toute planification manuelle de la même commande. Le profil français ne programme aucune collecte.

Avant la reprise de ventes en devises, inclure toutes les ventes concernées, y compris celles déjà préparées lors d’une exécution interrompue.

```php
use Nivcoo\Invoicing\HistoricalRates;

$rates = app(HistoricalRates::class);
foreach ($sales as $sale) {
    $rates->includeSale($sale);
}
$missing = $rates->prepare(storage_path('app/private/ecb'), dryRun: false);
```

Le contrôle utilise `currency` et `taxPoint` en secondes Unix. Seuls les jours ouvrés TARGET à partir de 15 h à Sofia nécessitent l’heure exacte du bulletin USD et GBP. Les ventes en euros sont ignorées. Le moteur consulte le registre, puis un dossier local facultatif de bulletins MID de la BCE nommés `YYYY-MM-DD.xml`, puis le flux RSS et le service de recherche MID pour les dates récentes. Le [dépôt de la BCE](https://www.ecb.europa.eu/press/shared/pdf/MID-Catalogue-and-Integration-Guide.en.pdf#page=34) conserve les bulletins environ 30 jours. Fournir uniquement des bulletins officiels dont la provenance a été vérifiée. Le contrôle du contenu ne vérifie pas la signature du fichier. Omettre le dossier si les publications sont déjà disponibles.

`prepare()` renvoie les dates manquantes dans l’ordre chronologique. Les résoudre avant l’émission. `dryRun: true` effectue les contrôles sans écriture. Sinon, le registre conserve les publications valides dans `fiscal_ecb_publications`, indépendamment du cache Laravel. Cette étape ne réserve aucun numéro. En JavaScript, utiliser `historicalRates(db, taxPoints, { dryRun, readRelease })`. La fonction facultative `readRelease(day)` renvoie une promesse contenant le XML ou `null` pour une date absente.

Si la méthode de conversion retenue autorise le [cours journalier BCE](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html), appeler `$rates->prepare(dailyRateFallback: true)`. Cette option vérifie également les observations USD et GBP nécessaires des jours ouvrés précédents. `$rates->dailyDates()` liste les jours passés pour lesquels le bulletin manque et une observation quotidienne valide existe. Le CLI et JavaScript renvoient ces dates dans `daily`. Transmettre `dailyRateFallback: true` uniquement aux ventes en devises des dates retenues, à la racine en PHP ou JSON, dans les options de `issueInvoice` en JavaScript. Le moteur privilégie les bulletins enregistrés, garde la règle du jour ouvré précédent avant 15 h à Sofia ou à la fermeture de TARGET, et exige le bulletin pour la journée en cours.

Le cours quotidien peut différer du dernier cours publié à l’instant du paiement. Il n’établit aucune heure de publication. À l’émission, le moteur relit la série officielle et conserve le cours et la date dans `euro.rate` avec `daily: true` uniquement en cas de recours au cours du jour sans horaire. Les avoirs reprennent le cours de la facture. Le serveur doit pouvoir joindre la BCE pendant ces opérations. Les factures bulgares émises avant le 1er janvier 2026 à Sofia affichent aussi la base et la TVA en BGN à la parité fixe de 1,95583 BGN par euro, sans arrondi intermédiaire.

### Présentation fixe ou variable

Pour une marque unique, garder simplement `brand`, `language` et `format` dans `config/invoicing.php`. `Invoicing::invoice($sale)` suffit. Pour une exception, passer une présentation au deuxième argument. Toutes ses propriétés sont facultatives.

```php
use Nivcoo\Invoicing\Facades\Invoicing;
use Nivcoo\Invoicing\InvoicePresentation;

$invoice = Invoicing::invoice($sale, new InvoicePresentation(
    name: 'Atelier', footer: 'atelier.example', language: 'fr', format: ['accent' => '#165899'],
));
```

Pour plusieurs enseignes d’un même vendeur, publier la configuration et définir `brands` avec des clés stables. Seul le logo du profil choisi est chargé à l’émission. `php artisan invoicing:check` vérifie tous les profils.

```php
'brands' => [
    'local' => [
        'name' => 'Atelier', 'footer' => 'atelier.example', 'language' => 'fr',
        'logo' => resource_path('images/atelier.svg'), 'format' => ['accent' => '#165899'],
    ],
    'international' => [
        'name' => 'Studio', 'footer' => 'studio.example', 'language' => 'en',
        'logo' => resource_path('images/studio.png'),
    ],
],
```

Dès que `brands` contient des profils, chaque nouvelle vente doit en sélectionner un. Utiliser `$sale['brand'] = $order->brand_key` ou passer `new InvoicePresentation(brand: $order->brand_key)`. Un champ `language` peut personnaliser la langue du client indépendamment de la devise. Le chemin du logo appartient à la configuration serveur. Le choix de la présentation ne modifie ni la société, ni le prestataire, ni la connexion, ni la série.

Pour centraliser ce choix, l’application peut fournir un présentateur au conteneur Laravel. Cet exemple retrouve la commande par sa référence de vente stable. Enregistrer la marque et la langue dès l’achat pour qu’un webhook, un renouvellement ou un job puisse les retrouver indépendamment du domaine et de la langue de la requête.

```php
namespace App\Billing;

use App\Models\Order;
use Nivcoo\Invoicing\Contracts\InvoicePresenter;
use Nivcoo\Invoicing\InvoicePresentation;

final class OrderPresenter implements InvoicePresenter
{
    public function present(array $sale): InvoicePresentation
    {
        $order = Order::where('invoice_ref', $sale['invoiceRef'])
            ->where('account_id', $sale['accountId'])->sole();

        return new InvoicePresentation(brand: $order->brand_key, language: $order->locale);
    }
}
```

Dans `App\Providers\AppServiceProvider::register()`, ajouter la liaison suivante.

```php
$this->app->bind(
    \Nivcoo\Invoicing\Contracts\InvoicePresenter::class,
    \App\Billing\OrderPresenter::class,
);
```

`Invoicing::invoice($sale)` appelle le présentateur pour chaque vente. Une présentation passée explicitement remplace le présentateur pour cet appel. Les valeurs fournies ont priorité sur les champs de la vente, puis sur le profil et les valeurs globales. La configuration partagée reste intacte. Aucune fermeture à stocker dans la configuration ou le job.

La facture conserve la clé de marque, le nom, le pied de page, les dimensions, l’empreinte du PNG et le format. La clé de dédoublonnage reste commune aux enseignes. Rejouer chaque vente avec la même marque. `Invoicing::credit($adjustment)` reprend la présentation de l’original sans appeler le présentateur. Les téléchargements servent toujours le PDF archivé.

Pour changer de logo, garder le fichier et le profil précédents et créer une nouvelle clé. Une empreinte différente bloque l’avoir avant la numérotation. Conserver le logo par défaut pour les factures émises sans profil.

## JavaScript et TypeScript

Le paquet fournit des modules ES et leurs types TypeScript. Les exemples utilisent Node.js 26.

```sh
npm install @nivcoo/invoicing
```

## Registre et archive

**Une série, un seul registre.** Réserver une base et une archive privées à chaque combinaison entreprise, série et environnement. Valider la série avec la comptabilité et centraliser l’émission des produits qui la partagent. Dans une application multi-entreprises, choisir la connexion, le vendeur, le logo et l’archive côté serveur. Les identifiants client, de vente et d’avoir doivent rester distincts entre produits partageant un registre.

Initialiser une seule fois sur une base sans registre. Choisir la migration Laravel, la commande `init` ou une fonction `initializeSqlite` ou `initializeMysql`. Elles fixent l’immatriculation et le pays de l’émetteur, le mode de test et la série. Les déclencheurs SQL protègent la chronologie, la continuité et la référence à la pièce d’origine. Ils interdisent de modifier ou de supprimer les documents émis. Les avoirs et les factures se suivent dans la même série.

Le registre sépare les pièces et PDF immuables (`fiscal_documents`), le suivi du règlement et de la livraison (`fiscal_document_state`), la série (`fiscal_series`) et les publications de change (`fiscal_ecb_publications`). D1 fixe la série dans le schéma et la première pièce. Seul l’adaptateur Stripe ajoute des curseurs de rapprochement. Laravel refuse d’annuler la migration d’un registre non vide. Une reconstruction complète telle que `migrate:fresh` détruit les données.

La version 2.1 exige la présentation complète dans chaque instantané émis (`IssuedDocument`). Utiliser un registre neuf ou un registre v2 vide. Les pièces émises avec un ancien format ne peuvent pas servir de base à un nouvel avoir ou à une reprise d’émission. Ne jamais relancer `init` sur un registre existant.

### MySQL et MariaDB

Pour le paquet npm, installer le pilote uniquement pour ces moteurs. Les tests d’intégration couvrent MySQL 8.4 et MariaDB 10.11 avec InnoDB, `utf8mb4` et `JSON_TABLE`.

```sh
npm install @nivcoo/invoicing mysql2@^3.27.0
```

Pour une application Node, reprendre `config` dans l’exemple plus bas en remplaçant `db` par `mysqlDatabase(pool)`. Le code suivant initialise le registre au déploiement. Utiliser le même pool pour les opérations de l’application et le fermer à l’arrêt. Avec MySQL 8 et `caching_sha2_password`, utiliser un socket local ou TLS avec un certificat vérifié dès la première connexion. Une connexion TCP sans TLS peut échouer après un redémarrage du serveur même si elle fonctionnait avec des identifiants en cache.

```ts
import { createPool } from "mysql2/promise";
import { initializeMysql, mysqlDatabase } from "@nivcoo/invoicing/mysql";

const pool = createPool({ uri: process.env.INVOICING_DATABASE_URL!, timezone: "Z" });
const db = mysqlDatabase(pool);
await initializeMysql(pool, config);
```

Pour le rapprochement de l’adaptateur Stripe, fournir `{ stripe: true }` en troisième argument. Prévoir les droits de création de tables, de clés étrangères et de déclencheurs pour l’installation. Le DDL MySQL valide implicitement ses opérations. Une erreur pendant l’installation nécessite de contrôler le schéma avant toute émission. La ligne de série est créée en dernier. Garder les droits d’administration hors du processus de facturation courant.

## Ligne de commande

Pour les intégrations hors Laravel, installer le paquet npm dans les dépendances de production. La commande `invoicing` reçoit un objet JSON sur l’entrée standard. Elle écrit un résultat JSON sur la sortie standard ou un objet `{"error":"…"}` sur la sortie d’erreur avec un code de sortie non nul.

Pour réutiliser le moteur, lancer `invoicing batch`. Envoyer une ligne JSON par pièce, avec `command` égal à `invoice` ou `credit` et `input` contenant l’objet complet de la commande, configuration comprise. Attendre la ligne `{"result":…}` sur la sortie standard avant la pièce suivante. En cas d’erreur de traitement, le moteur écrit `{"error":"…"}` sur cette même sortie et s’arrête avec un code non nul. Fermer l’entrée standard à la fin du lot. Si le processus s’arrête sans réponse complète, vérifier le registre ou rejouer la même référence.

Pour obtenir un reçu sans accès SQL, utiliser `invoicing receipt` avec les champs de `paymentReceipt()` et la configuration serveur dans `config`. La réponse contient le PDF en `base64`. Pour plusieurs reçus, lancer `invoicing receipt-batch` et suivre le même protocole que `batch` avec `command` égal à `receipt`. En JavaScript, `renderPaymentReceipt(receipt, brand)` renvoie un `Uint8Array`. Fournir `seller`, `test` et le `format` souhaité dans le reçu puis les ressources dans le paramètre `brand`. Hors Laravel, l’application conserve le PDF.

Pour les commandes du registre, définir `INVOICING_DATABASE_URL` dans l’environnement du processus. Donner un chemin SQLite privé, une URL `file:` ou une URL `mysql://utilisateur:mot-de-passe@hote:3306/base` pour les deux serveurs SQL. Encoder les caractères spéciaux des identifiants dans l’URL, sans paramètres ni fragment. Pour une connexion distante, activer `INVOICING_MYSQL_TLS=true` avec un certificat reconnu.

Utiliser `INVOICING_MYSQL_CA` pour le chemin d’un certificat CA privé ou `INVOICING_MYSQL_SOCKET` pour un socket local. Enregistrer cette vente de test dans `vente.json`. Le champ `config` est commun à toutes les commandes et doit être construit côté serveur. En production, renseigner `config.test` à `false` et fournir le chemin absolu d’une archive privée durable dans `config.archive`. Fournir un logo de confiance dans `brand.png` en base64, dans `brand.svg` en texte ou dans `brand.logo` par chemin absolu.

```json
{
  "config": {
    "test": true, "provider": "boutique", "firstNumber": 1, "language": "fr",
    "seller": {
      "name": "Exemple Ltd", "address": "1 Test St, Sofia", "country": "BG",
      "registration": "000000000", "vatId": "BG000000000"
    },
    "brand": {
      "name": "Exemple", "footer": "exemple.test",
      "svg": "<svg xmlns='http://www.w3.org/2000/svg' width='32' height='32'><circle cx='16' cy='16' r='15'/></svg>"
    }
  },
  "accountId": "client-42", "invoiceRef": "commande-42", "eventRef": "paiement-7",
  "taxPoint": 1782864000, "currency": "eur", "taxReason": "standard", "status": "paid",
  "customer": { "name": "Client Exemple", "address": "2 Test St, Sofia", "country": "BG" },
  "lines": [
    { "kind": "services", "description": "Hébergement", "quantity": 1, "unitGross": 1200, "rate": 20 }
  ],
  "totals": { "net": 1000, "vat": 200, "gross": 1200 }
}
```

```sh
export INVOICING_DATABASE_URL="$PWD/test.sqlite"
./node_modules/.bin/invoicing init < vente.json
./node_modules/.bin/invoicing invoice < vente.json
./node_modules/.bin/invoicing pdf < vente.json
```

| Commande | Données en plus de `config` | Résultat |
| --- | --- | --- |
| `init` | Aucune, à exécuter une fois | `{ok: true}` |
| `check` | Aucune, vérifie la série, le logo et l’accès à l’archive | `{ok: true}` |
| `schema` | `driver` parmi `sqlite`, `mysql` ou `mariadb`. Génère le schéma sans connexion. | `statements` et `seed` avec `sql` et `bindings` |
| `invoice` | Voir la vente ci-dessus. `issuedAt` indique la [date d’émission](#date-démission) si elle est connue. `totals` contrôle les montants attendus. Omettre `status` pour une facture ouverte. Pour la France, ajouter `france` avec les [mentions françaises](#mentions-françaises). | Document numéroté |
| `credit` | `accountId`, `invoiceRef` de la facture, `eventRef`, `source`, `taxPoint`, `amount` TTC positif, `reason` et éventuellement `vat`, `allocations` et `transactionOnly` | Avoir lié à la facture |
| `settle` | `accountId`, `invoiceRef`, `status` parmi `paid`, `void` ou `uncollectible` | `{ok: true}` |
| `history` | `accountId`, éventuellement `cursor` ou `limit` (1 à 100) et `offset` | `items`, `next` et, avec pagination explicite, `total` et `limit` |
| `pdf` | `accountId` et soit `number` de la pièce, soit `invoiceRef` de la vente | `{base64}` |
| `render-invoice` | `accountId`, `invoiceRef`, `number` et éventuellement `invoiceDates` pour produire une copie de la facture enregistrée | `{base64}` |
| `journal`, `vat` | `month` comme `2026-09` ou `quarter` comme `2026-Q3` respectivement | `{csv}` |
| `collect-rates` | Aucune | `{ok: true}` |
| `historical-rates` | `taxPoints` (secondes Unix), `dryRun` (booléen), `directory` et `dailyRateFallback` facultatifs | `{missing: string[], daily?: string[]}` |

Avec plusieurs marques, renseigner `config.brands` comme dans la [configuration Laravel](#présentation-fixe-ou-variable). Pour `invoice`, passer la clé dans `brand` à la racine du message. L’objet facultatif `presentation` accepte `brand`, `language`, `name`, `footer` et `format`. Omettre ces options pour `credit`, qui retrouve le profil par sa clé.

### Intégration des paiements

Avec Cashier ou un autre système de paiement, conserver les achats, les abonnements et la vérification des événements dans l’application. Émettre une pièce par vente avec une référence stable, y compris pour un achat invité ou un paiement réparti entre solde et carte. Attribuer une référence distincte à chaque renouvellement et renseigner `start` et `end` sur ses lignes. Une remise et l’utilisation d’un moyen de paiement ont des effets différents sur les lignes. Utiliser les totaux de vente vérifiés par l’application.

En cas d’échec après numérotation, rejouer la même requête pour terminer l’archivage ou l’enregistrement du paiement. Dédupliquer les notifications avec l’entreprise, la série et le numéro renvoyé. Un remboursement donne lieu à un avoir avec une `source` stable, même si plusieurs événements signalent l’opération. Lors d’une reprise, définir une date de bascule et un seul émetteur pour chaque vente. Conserver l’accès aux pièces antérieures.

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
  documentFormat, invoiceTotals, issueCredit, issueInvoice, languageFor, priceLine, settleInvoice,
  type Invoicing,
} from "@nivcoo/invoicing";
import { pdfAssets } from "@nivcoo/invoicing/assets";
import { filesystemArchive } from "@nivcoo/invoicing/filesystem";
import { initializeSqlite, sqliteDatabase } from "@nivcoo/invoicing/sqlite";

const firstNumber = 3000000001;
const sqlite = new DatabaseSync("test.sqlite");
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

if (process.argv.includes("--init")) await initializeSqlite(sqlite, config);
const account = { id: "client-42" };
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
await settleInvoice(config, account.id, "commande-42", "paid");
const credit = await issueCredit(config, account, "retour-7", "commande-42", invoice, {
  source: "avoir-7", reason: "Retour d’un carnet", taxPoint: taxPoint + 86400,
  amount: 1080, allocations: [{ line: 0, quantity: 1, amount: 1080 }],
});
console.log(invoice.number, invoice.gross, credit.number, credit.gross);
sqlite.close();
```

Les deux carnets coûtent 24,00 € TTC avant la remise de 2,40 €. La personnalisation ajoute 5,00 € HT. La facture totalise **23,00 € HT, 4,60 € de TVA et 27,60 € TTC**. Le retour d’un carnet produit un avoir de **−10,80 € TTC**, dont −1,80 € de TVA. L’application effectue le remboursement séparément.

### Marques en JavaScript

Préparer les ressources de chaque logo une fois avec `pdfAssets`. Pour émettre, passer une copie de la configuration avec `brand: { ...assets, key: "local", name: "Atelier", footer: "atelier.example" }` et les options `format` souhaitées. Pour un avoir, sélectionner la marque avec `original.brand.key` dans la configuration serveur puis appeler `issueCredit`. Ne jamais modifier la configuration d’une autre vente en cours.

### React et navigateur

Importer les calculs seuls dans le panier. Le serveur doit retrouver les prix, les remises et les taux autorisés, puis recalculer la vente avant l’émission. Garder les accès SQL et les fichiers privés sur le serveur.

```ts
import { priceLine, invoiceTotals } from "@nivcoo/invoicing/pricing";

const line = priceLine({ kind: "goods", description: "Carnet", quantity: 2, unitGross: 1200, rate: 20 });
const total = invoiceTotals([line]);
```

### Prix, remises et dates

- `priceLine` accepte une quantité entière positive, une description, une catégorie `goods` ou `services` et un taux en pourcentage avec deux décimales au plus, par exemple `5.5`. Préciser l’unité de mesure dans `unit` si nécessaire. Les prix, les remises et les totaux sont des centimes entiers et doivent rester dans la plage des entiers sûrs de JavaScript.
- Choisir `unitNet` et éventuellement `discountNet` pour les prix HT, ou `unitGross` et `discountGross` pour les prix TTC. La remise porte sur la ligne entière. Elle ne peut pas dépasser le prix multiplié par la quantité.
- Le calcul arrondit la TVA au centime le plus proche après remise, le demi-centime vers le haut. En TTC, la remise HT correspond à la différence des bases HT avant et après remise. `invoiceTotals(lines)` additionne les montants arrondis des lignes et renvoie `{ net, vat, gross }`. Une facture doit avoir un total TTC positif.
- Fournir les dates en secondes Unix. `taxPoint` indique la date du fait générateur. Les champs facultatifs `start` et `end` délimitent la période de la ligne, fin exclue.

### Date d’émission

Le registre utilise par défaut la date de l’émission. Pour renseigner une date d’émission documentée, fournir `issuedAt` en secondes Unix à la racine de la vente Laravel ou JSON. En JavaScript, transmettre `{ issuedAt }` en sixième argument de `issueInvoice`. La date de paiement ne suffit pas à établir une date d’émission. Les avoirs sont datés au moment de leur émission.

Une date future ou antérieure à la dernière pièce du registre est refusée. Plusieurs pièces peuvent partager la même seconde. Une nouvelle demande pour la même vente conserve le numéro, la date et le PDF initial. Garder les mêmes références, le même `taxPoint` et la même date si elle est fournie.

### Dates affichées et copie d’une facture

Pour afficher la date de paiement comme date de l’opération, passer `invoiceDates` à la racine de la vente PHP ou JSON, ou dans les options de `issueInvoice`. Les dates sont des secondes Unix. Le moteur compare les jours dans le fuseau du vendeur.

- `{ "paidAt": 1751284800 }` affiche la date de l’opération et ajoute la date d’émission si les jours diffèrent.
- Avec `requestedAt`, la comparaison porte sur la demande et le paiement. Une demande traitée le lendemain garde ainsi la présentation choisie le jour de la demande.
- `transactionOnly: true` affiche uniquement la date de l’opération. Cette option exclut `requestedAt`.

Pour un avoir, la date de l’opération correspond au `taxPoint` du remboursement ou de l’ajustement. La date d’émission apparaît si le jour diffère. Pour un import, `transactionOnly: true` à la racine de l’ajustement affiche uniquement la date de l’opération en en-tête. Le renvoi à la facture d’origine indique alors son numéro et la date de son paiement ou, à défaut, son `taxPoint`.

Ces options de présentation ne modifient ni `issuedAt`, ni `taxPoint`, ni le journal. Vérifier les mentions applicables avant de choisir la présentation.

En Laravel, `$invoicing->renderInvoice($accountId, $invoiceRef, $number, $invoiceDates)` renvoie les octets d’une copie. Le dernier argument est facultatif. Le moteur vérifie l’identité de la facture, le PDF enregistré et le logo, puis réutilise les données et le format enregistrés. Cette opération ne réserve aucun numéro et ne remplace ni le PDF du registre ni l’archive. La méthode `pdf()` continue de renvoyer l’original.

### Données absentes

Par défaut, le nom, le pays et l’adresse du client sont obligatoires. Pour une facture d’un vendeur bulgare, l’application peut fournir explicitement `customer.address: null` et `allowMissing: ["customer.address"]` après vérification des obligations applicables. En PHP et JSON, placer l’option à la racine de la vente. En JavaScript, utiliser le sixième argument de `issueInvoice` ou le troisième de `renderDocument`.

La liste est vide par défaut. Les seules valeurs acceptées sont `customer.address` et `taxBasis`. Construire la liste côté serveur pour la seule vente concernée. Elle ne modifie aucun autre contrôle et ne figure ni dans le PDF ni dans le registre. Le PDF indique le pays seul sous le nom et la colonne d’adresse du journal reste vide. Un avoir conserve les coordonnées de la facture initiale. Une chaîne vide ou un champ absent est refusé.

Lorsque les données établissent uniquement qu’aucune TVA n’a été facturée, un vendeur bulgare peut indiquer `taxReason: "untaxed"` avec `allowMissing: ["taxBasis"]`. Toutes les lignes doivent avoir une taxe et un taux de calcul nuls. Le document indique le montant de TVA nul et laisse le taux indéterminé. Le journal conserve la catégorie et les avoirs en héritent. Les régimes `zero_rate` et `exempt` exigent toujours un fondement. Cette option ne justifie aucune exonération et ne garantit pas la conformité du document. Vérifier les mentions et le traitement fiscal avec la comptabilité avant émission.

### Passage à la version 3

Le sixième argument JavaScript accepte uniquement les options facultatives `issuedAt`, `invoiceDates`, `dailyRateFallback` et `allowMissing`. En PHP et JSON, transmettre la date directement dans `issuedAt`. Utiliser `invoiceRef` pour identifier la vente et `eventRef` pour l’événement. Les commandes `invoice` et `credit` refusent les champs inconnus. Le schéma SQL reste identique et les documents déjà numérotés restent intacts.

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

Passer directement D1 à `db` et appliquer `await invoiceSchema(firstNumber, country, numbering)` depuis `@nivcoo/invoicing/schema` via une migration. La première pièce fixe le vendeur et le mode de la série. Préparer les ressources PDF à la compilation avec `buildPdfAssets(svg, target, languages)` depuis `@nivcoo/invoicing/assets`. Garder les imports disque et SQLite hors du Worker.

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

`pdfAssets(logo, languages?: string[])` accepte les octets d’un PNG ou un SVG en texte et renvoie `fonts`, `scripts` et `wordmark` pour `FiscalBrand`. Seul le rendu SVG charge WebAssembly. Le logo obtenu est un PNG en base64, avec `logoWidth` de 1 à 180 et `logoHeight` de 1 à 34 points. Le CLI et Laravel sélectionnent les polices selon le texte imprimé, indépendamment de la langue du document. Inter couvre notamment le cyrillique. Les polices complémentaires couvrent le japonais, le chinois, le coréen, l’arabe, le devanagari et le bengali. En JavaScript, si `languages` est filtré, inclure les écritures nécessaires ou fournir `loadScript` à la marque pour charger les polices à la demande. Le PDF incorpore uniquement les glyphes utilisés.

Pour `fiscalHistory(config, accountId, cursor?)`, `fiscalInvoiceNumber(config, accountId, invoiceRef)` et `readDocumentPdf(config, accountId, number)`, déduire le compte de la session autorisée. La recherche par référence tient compte du prestataire. L’historique couvre tous les prestataires du compte. Servir les PDF en privé sans mise en cache.

Réserver `salesJournalCsv(config, "2026-09")` aux personnes autorisées à consulter toutes les ventes. Le mois est celui de l’émission à Paris ou Sofia selon le vendeur. La fonction renvoie un flux CSV en UTF-8 séparé par des points-virgules, ou `null` si le mois est invalide. Pour totaliser plusieurs devises, additionner les colonnes `net_eur`, `vat_eur` et `gross_eur`. Les colonnes `ecb_date` et `units_per_eur` précisent la date et le cours retenus pour chaque pièce en devise étrangère.

Avec les mêmes droits, `euVatQuarterCsv(config, "2026-Q3")` regroupe les services portant `euConsumerVat` par régime, pays du client, pays de taxation et taux. Le trimestre suit le fait générateur à Sofia. Les avoirs figurent en négatif au trimestre de correction avec le trimestre de la vente initiale. Les pièces annulées sont exclues. Pour les ventes OSS en devise étrangère, attendre le cours de la BCE du dernier jour du trimestre de vente ou la première publication suivante. Les ventes `small_seller` conservent les montants en euros des pièces. Rapprocher ce relevé des autres canaux de vente avant déclaration.

Chaque taux de TVA a sa propre ligne dans le CSV. Additionner les lignes d’une pièce pour retrouver ses totaux. Importer les numéros comme du texte pour conserver les zéros initiaux.

## Publier une version

Le dépôt produit les deux paquets depuis les mêmes sources. Après une modification du moteur, exécuter `pnpm run runtime` et inclure les fichiers générés de `runtime/` dans le commit. La CI reconstruit ces fichiers et contrôle leur contenu, les tests et l’archive npm.

1. Mettre à jour `version` dans `package.json`, pousser sur `main` et attendre la réussite du [workflow](https://github.com/nivcoo/invoicing/actions/workflows/publish.yml).
2. Créer sur ce commit un tag stable `vX.Y.Z` correspondant à la version et pousser le tag. Packagist suit les branches et les tags via son webhook. GitHub Actions publie l’archive npm après vérification, avec l’identité OIDC de l’environnement `npm`.
3. Vérifier la version sur [npm](https://www.npmjs.com/package/@nivcoo/invoicing) et [Packagist](https://packagist.org/packages/nivcoo/laravel-invoicing) avant de mettre à jour les applications.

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
