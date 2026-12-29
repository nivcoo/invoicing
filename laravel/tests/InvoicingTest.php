<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Tests;

use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Filesystem\Filesystem;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Process;
use Illuminate\Support\Facades\Schema;
use LogicException;
use Nivcoo\Invoicing\Contracts\InvoicePresenter;
use Nivcoo\Invoicing\Facades\Invoicing;
use Nivcoo\Invoicing\HistoricalRates;
use Nivcoo\Invoicing\InvoicingException;
use Nivcoo\Invoicing\InvoicePresentation;
use Nivcoo\Invoicing\InvoicingServiceProvider;
use Nivcoo\Invoicing\Models\FiscalDocument;
use Orchestra\Testbench\TestCase;

final class InvoicingTest extends TestCase
{
    private string $directory;

    protected function getPackageProviders($app): array
    {
        return [InvoicingServiceProvider::class];
    }

    protected function defineEnvironment($app): void
    {
        $app['config']->set('invoicing.seller.country', 'BG');
    }

    protected function setUp(): void
    {
        parent::setUp();

        $this->directory = sys_get_temp_dir().'/invoicing-'.bin2hex(random_bytes(12));
        mkdir($this->directory, 0700);
        $database = $this->directory.'/ledger.sqlite';
        touch($database);
        $logo = $this->directory.'/logo.svg';
        file_put_contents($logo, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="32"><circle cx="16" cy="16" r="15"/></svg>');
        config([
            'database.default' => 'testing',
            'database.connections.testing' => ['driver' => 'sqlite', 'database' => ':memory:'],
            'database.connections.ledger' => ['driver' => 'sqlite', 'database' => $database],
            'invoicing.connection' => 'ledger',
            'invoicing.test' => true,
            'invoicing.first_number' => 1,
            'invoicing.seller' => [
                'name' => 'Example', 'address' => '1 Example Street, Sofia', 'country' => 'BG',
                'registration' => '000000000', 'vatId' => 'BG000000000',
            ],
            'invoicing.brand' => ['name' => 'Example', 'footer' => 'Example', 'logo' => $logo],
            'invoicing.archive' => $this->directory.'/archive',
        ]);
        self::assertSame(0, Artisan::call('migrate'));
    }

    protected function tearDown(): void
    {
        DB::purge('ledger');
        (new Filesystem)->deleteDirectory($this->directory);
        parent::tearDown();
    }

    private function sale(array $options = [], ?InvoicePresentation $presentation = null): array
    {
        return Invoicing::invoice($options + [
            'accountId' => 42, 'invoiceRef' => 'order-1', 'eventRef' => 'payment-1', 'status' => 'paid',
            'customer' => ['name' => 'Buyer', 'address' => '2 Example Street, Sofia', 'country' => 'BG'],
            'currency' => 'eur', 'taxReason' => 'standard', 'taxPoint' => 1782864000,
            'lines' => [['kind' => 'services', 'description' => 'Abonnement', 'quantity' => 1, 'unitGross' => 600, 'rate' => 20]],
        ], $presentation);
    }

    private function credit(): array
    {
        return Invoicing::credit([
            'accountId' => 42, 'invoiceRef' => 'order-1', 'eventRef' => 'refund-1', 'source' => 'credit-1',
            'taxPoint' => 1782867600, 'amount' => 240, 'reason' => 'Remboursement partiel',
        ]);
    }

    public function test_laravel_automatically_schedules_the_rate_collector_for_bulgarian_sellers(): void
    {
        $events = collect(app(Schedule::class)->events())->filter(
            fn ($event) => str_contains((string) $event->command, 'invoicing:collect-rates')
        );
        $event = $events->sole();
        self::assertSame('0 17-22 * * *', $event->expression);
        self::assertSame('Europe/Sofia', $event->timezone);
        self::assertTrue($event->withoutOverlapping);
        self::assertTrue($event->runInBackground);
    }

    public function test_historical_rates_are_checked_before_numbering_and_reused_offline(): void
    {
        $rates = app(HistoricalRates::class);
        $rates->includeSale(['currency' => 'eur']);
        self::assertSame([], $rates->prepare(dailyRateFallback: true));
        self::assertSame([], $rates->dailyDates());
        $this->assertThrows(fn () => $rates->includeSale(['currency' => 'usd']), InvoicingException::class);

        $time = strtotime('2025-07-01 17:00:00 UTC');
        $rates->includeSale(['currency' => 'usd', 'taxPoint' => $time]);
        $rates->includeSale(['currency' => 'gbp', 'taxPoint' => $time + 60]);
        $file = $this->directory.'/2025-07-01.xml';
        file_put_contents($file, '<invalid/>');
        $this->assertThrows(fn () => $rates->prepare($this->directory), InvoicingException::class);
        file_put_contents($file, <<<'XML'
            <escb:externalMessage xmlns:escb="http://escb.ecb.int/MarketInformationDissemination">
              <escb:header>
                <escb:releaseType>EuroForeignExchangeReferenceRates</escb:releaseType>
                <escb:publicationDateTime>2025-07-01T15:55:05</escb:publicationDateTime>
              </escb:header>
              <escb:body><escb:content>
                <fx:eurofxref refcur="EUR" refamt="1" xmlns:fx="http://escb.ecb.int/eurofxref">
                  <fx:dailyrates id="01 July 2025">
                    <fx:currency code="USD" rate="1.25"/>
                    <fx:currency code="GBP" rate="0.75"/>
                  </fx:dailyrates>
                </fx:eurofxref>
              </escb:content></escb:body>
            </escb:externalMessage>
            XML);
        $ledger = DB::connection('ledger');
        self::assertSame([], $rates->prepare($this->directory, dryRun: true));
        self::assertFalse($ledger->table('fiscal_ecb_publications')->exists());
        self::assertSame([], $rates->prepare($this->directory));
        unlink($file);
        self::assertSame([], $rates->prepare());
        $row = $ledger->table('fiscal_ecb_publications')->sole();
        self::assertSame(strtotime('2025-07-01 13:55:05 UTC'), $row->published_at);
        self::assertFalse($ledger->table('fiscal_documents')->exists());
        $sale = $this->sale([
            'issuedAt' => $time,
            'currency' => 'usd', 'taxPoint' => $time,
        ]);
        self::assertSame('1.25', $sale['euro']['rate']['unitsPerEuro']);
        self::assertSame('0000000001', $sale['number']);
    }

    public function test_bulgarian_sales_and_credits_preserve_an_explicitly_missing_customer_address(): void
    {
        $customer = ['name' => 'Buyer', 'address' => null, 'country' => 'BG'];
        $saleData = ['customer' => $customer];
        $this->assertThrows(fn () => $this->sale($saleData), InvoicingException::class);
        $dated = ['issuedAt' => 1782864000] + $saleData;
        $this->assertThrows(fn () => $this->sale($dated), InvoicingException::class);
        foreach ([[], true, 'customer.address', ['customer.name']] as $invalid) {
            $this->assertThrows(fn () => $this->sale(['allowMissing' => $invalid] + $dated), InvoicingException::class);
        }

        $options = ['allowMissing' => ['customer.address']] + $dated;
        $sale = $this->sale($options);
        self::assertSame('0000000001', $sale['number']);
        self::assertNull($sale['customer']['address']);
        self::assertSame($sale, $this->sale($options));
        $snapshot = FiscalDocument::forAccount(42)->sole()->snapshot;
        self::assertNull($snapshot['customer']['address']);
        self::assertArrayNotHasKey('allowMissing', $snapshot);
        self::assertStringContainsString(';"Buyer";"BG";"";', Invoicing::journal('2026-07'));

        $credit = $this->credit();
        self::assertSame($sale['issuedAt'], $credit['original']['issuedAt']);
        self::assertNull($credit['customer']['address']);
        self::assertArrayNotHasKey('allowMissing', $credit);
        self::assertStringStartsWith('%PDF-', Invoicing::pdf(42, $credit['number']));

        $current = $this->sale([
            'invoiceRef' => 'order-2', 'eventRef' => 'payment-2', 'customer' => $customer,
            'allowMissing' => ['customer.address'],
        ]);
        self::assertNull($current['customer']['address']);
        self::assertGreaterThanOrEqual($credit['issuedAt'], $current['issuedAt']);
    }

    public function test_explicit_issue_dates_are_preserved_on_replay_and_in_the_journal(): void
    {
        $options = ['issuedAt' => 1748779200, 'taxPoint' => 1748779140];
        $this->assertThrows(fn () => $this->sale([
            'historical' => ['reference' => 'sale-1', 'issuedAt' => $options['issuedAt']],
        ]), InvoicingException::class);
        $sale = $this->sale($options);
        self::assertSame($options['issuedAt'], $sale['issuedAt']);
        self::assertArrayNotHasKey('historical', $sale);
        self::assertSame($sale, $this->sale($options));
        self::assertSame($sale, $this->sale(['taxPoint' => $options['taxPoint']]));
        self::assertSame($sale['issuedAt'], Invoicing::history(42)['items'][0]['date']);
        $invoice = FiscalDocument::forAccount(42)->sole();
        self::assertArrayNotHasKey('historical', $invoice->snapshot);
        self::assertSame($sale['issuedAt'], $invoice->issued_at->getTimestamp());
        self::assertSame($options['taxPoint'], $invoice->tax_point->getTimestamp());
        self::assertStringContainsString('0000000001', Invoicing::journal('2025-06'));
        $this->assertThrows(fn () => $this->sale(['issuedAt' => 1748779201] + $options), InvoicingException::class);
    }

    public function test_sale_and_credit_share_the_same_archive_and_ledger(): void
    {
        $sale = $this->sale(['language' => 'fr']);
        self::assertSame('0000000001', $sale['number']);
        self::assertSame($sale, $this->sale(['language' => 'fr']));
        $credit = $this->credit();
        self::assertSame($sale['number'], $credit['original']['number']);
        $history = Invoicing::history(42);
        self::assertSame([-240, 600], array_column($history['items'], 'amount'));
        self::assertSame([null, 'paid'], array_column($history['items'], 'status'));

        $pdf = Invoicing::pdf(42, $sale['number']);
        self::assertStringStartsWith('%PDF-', $pdf);
        self::assertSame($pdf, Invoicing::invoicePdf(42, 'order-1'));
        self::assertStringEqualsFile($this->directory.'/archive/0000000001.pdf', $pdf);

        $invoice = FiscalDocument::forAccount(42)->invoices()->sole();
        self::assertSame($sale['number'], $invoice->snapshot['number']);
        self::assertArrayNotHasKey('pdf', $invoice->toArray());
        self::assertTrue($invoice->credits()->sole()->original->is($invoice));
        self::assertFalse(FiscalDocument::forAccount(43)->exists());
        $this->expectException(InvoicingException::class);
        Invoicing::pdf(43, $sale['number']);
    }

    public function test_separate_credit_archive_keeps_a_single_series_inside_and_outside_a_batch(): void
    {
        $credits = $this->directory.'/credits';
        config(['invoicing.credit_archive' => $credits]);
        Invoicing::batch(function () {
            self::assertSame('0000000001', $this->sale()['number']);
            self::assertSame('0000000002', $this->credit()['number']);
        });

        self::assertStringEqualsFile($this->directory.'/archive/0000000001.pdf', Invoicing::pdf(42, '0000000001'));
        self::assertStringEqualsFile($credits.'/0000000002.pdf', Invoicing::pdf(42, '0000000002'));
        self::assertFileDoesNotExist($this->directory.'/archive/0000000002.pdf');
        self::assertFileDoesNotExist($credits.'/0000000001.pdf');
        self::assertSame('0000000002', $this->credit()['number']);
        self::assertSame(2, FiscalDocument::count());
    }

    public function test_payment_receipts_use_the_private_archive_inside_transactions_without_a_ledger(): void
    {
        $receipts = $this->directory.'/receipts';
        $number = Invoicing::receiptNumber('payment-42');
        self::assertSame('R-'.strtoupper(substr(hash('sha256', 'payment-42'), 0, 12)), $number);
        $this->assertThrows(fn () => Invoicing::receiptNumber(' '), InvoicingException::class);
        $payment = [
            'number' => $number, 'brand' => 'store', 'paidAt' => 1738071000, 'paymentReference' => 'payment-42',
            'gross' => 1200, 'currency' => 'eur', 'description' => 'Abonnement', 'provider' => 'card',
        ];
        config([
            'invoicing.connection' => 'unavailable',
            'invoicing.receipt_archive' => $receipts,
            'invoicing.brands' => ['store' => config('invoicing.brand') + ['language' => 'fr']],
        ]);
        $this->assertThrows(fn () => Invoicing::downloadReceipt($number), InvoicingException::class);
        self::assertDirectoryDoesNotExist($receipts);
        $pdf = DB::connection('ledger')->transaction(fn () => Invoicing::paymentReceipt($payment));
        self::assertStringStartsWith('%PDF-', $pdf);
        self::assertStringEqualsFile($receipts.'/'.$number.'.pdf', $pdf);
        config(['invoicing.node' => 'unavailable', 'invoicing.brands' => []]);
        self::assertSame($pdf, Invoicing::paymentReceipt($payment));
        self::assertSame($pdf, Invoicing::downloadReceipt($number));
        $this->assertThrows(fn () => Invoicing::downloadReceipt('../'.$number), InvoicingException::class);
        $this->assertThrows(fn () => Invoicing::paymentReceipt([]), InvoicingException::class);
        self::assertSame(0, DB::connection('ledger')->table('fiscal_documents')->count());
    }

    public function test_rendering_in_a_batch_does_not_replace_the_original_invoice_or_reserve_a_number(): void
    {
        $paidAt = 1738071000;
        $number = $this->sale(['taxPoint' => $paidAt, 'issuedAt' => $paidAt + 86400])['number'];
        $original = Invoicing::pdf(42, $number);
        $copy = Invoicing::batch(fn () => Invoicing::renderInvoice(42, 'order-1', $number, [
            'paidAt' => $paidAt, 'requestedAt' => $paidAt,
        ]));
        self::assertStringStartsWith('%PDF-', $copy);
        self::assertNotSame($original, $copy);
        self::assertSame($original, Invoicing::pdf(42, $number));
        self::assertStringEqualsFile(config('invoicing.archive').'/'.$number.'.pdf', $original);
        self::assertSame(1, FiscalDocument::count());
        $this->assertThrows(fn () => Invoicing::renderInvoice(43, 'order-1', $number), InvoicingException::class);
        $credit = $this->credit();
        self::assertSame('0000000002', $credit['number']);
        $this->assertThrows(fn () => Invoicing::renderInvoice(42, 'order-1', $credit['number']), InvoicingException::class);
    }

    public function test_receipt_batches_do_not_consume_fiscal_numbers_or_share_a_transaction_with_issuance(): void
    {
        config(['invoicing.receipt_archive' => $this->directory.'/receipts']);
        Invoicing::batch(function () {
            foreach ([1, 2, 3] as $i) {
                $number = 'R-'.$i;
                $pdf = DB::connection('ledger')->transaction(fn () => Invoicing::paymentReceipt([
                    'number' => $number, 'paidAt' => 1738071000 + $i, 'gross' => 2300,
                    'currency' => 'usd', 'description' => 'Subscription', 'provider' => 'card',
                ]));
                self::assertSame($pdf, Invoicing::downloadReceipt($number));
                if ($i === 1) {
                    self::assertSame('0000000001', $this->sale()['number']);
                }
            }
            self::assertSame('0000000002', $this->credit()['number']);
        });
        self::assertSame(2, FiscalDocument::count());
    }

    public function test_receipt_reuses_the_first_complete_copy_without_issuing_a_fiscal_number(): void
    {
        $receipts = $this->directory.'/receipts';
        config(['invoicing.receipt_archive' => $receipts]);
        $pdf = "%PDF-1.7\nreceipt\n%%EOF\n";
        $receipt = Invoicing::receipt('R-42', function () use ($pdf) {
            self::assertSame($pdf, Invoicing::receipt('R-42', fn () => $pdf));

            return "%PDF-1.7\nconcurrent render\n%%EOF\n";
        });

        self::assertSame($pdf, $receipt);
        self::assertStringEqualsFile($receipts.'/R-42.pdf', $pdf);
        self::assertSame($pdf, Invoicing::receipt('R-42', fn () => self::fail('Rendered an archived receipt again.')));
        self::assertSame(['R-42.pdf'], array_values(array_diff(scandir($receipts), ['.', '..'])));
        self::assertSame(0, FiscalDocument::count());
        self::assertSame('0000000001', $this->sale()['number']);
    }

    public function test_receipt_rejects_unsafe_paths_invalid_content_and_broken_archives(): void
    {
        $render = fn () => self::fail('Unexpected receipt rendering.');
        config(['invoicing.receipt_archive' => null]);
        $this->assertThrows(fn () => Invoicing::receipt('R-1', $render), InvoicingException::class);
        $receipts = $this->directory.'/receipts';
        config(['invoicing.receipt_archive' => $receipts]);
        foreach (['', '../invoice', 'a/b', 'a\\b', 'c:1', 'nul', 'COM1', 'report.pdf', "R\n", str_repeat('a', 129)] as $unsafe) {
            $this->assertThrows(fn () => Invoicing::receipt($unsafe, $render), InvoicingException::class);
        }
        foreach ([null, '', 'not PDF', '%PDF-1.7'] as $invalid) {
            $this->assertThrows(fn () => Invoicing::receipt('R-1', fn () => $invalid), InvoicingException::class);
        }
        $this->assertThrows(fn () => Invoicing::receipt('R-1', fn () => throw new LogicException('Render failed')), LogicException::class);
        self::assertFileDoesNotExist($receipts.'/R-1.pdf');

        file_put_contents($receipts.'/R-1.pdf', '%PDF-1.7');
        $this->assertThrows(fn () => Invoicing::receipt('R-1', $render), InvoicingException::class);
        self::assertStringEqualsFile($receipts.'/R-1.pdf', '%PDF-1.7');
        mkdir($receipts.'/R-2.pdf');
        $this->assertThrows(fn () => Invoicing::receipt('R-2', $render), InvoicingException::class);
        if (PHP_OS_FAMILY !== 'Windows') {
            file_put_contents($this->directory.'/other.pdf', "%PDF-1.7\nother\n%%EOF\n");
            symlink($this->directory.'/other.pdf', $receipts.'/R-3.pdf');
            $this->assertThrows(fn () => Invoicing::receipt('R-3', $render), InvoicingException::class);
        }
    }

    public function test_batch_stops_on_timeout_without_automatically_reissuing_a_document(): void
    {
        config(['invoicing.timeout' => 1]);
        Process::fake(fn () => Process::describe()->output('{"result":{"number":"0000000001"}}')->runsFor(iterations: 2000));

        $this->assertThrows(function () {
            Invoicing::batch(function () {
                self::assertSame('0000000001', $this->sale()['number']);
                $this->credit();
            });
        }, InvoicingException::class, 'The invoicing engine timed out while issuing a document.');
        Process::assertRanTimes(fn ($process) => $process->command[2] === 'batch', 1);
    }

    public function test_batch_reuses_the_scoped_engine_and_resumes_after_archive_failure(): void
    {
        $ledger = app(\Nivcoo\Invoicing\Invoicing::class);
        $archive = config('invoicing.archive');
        $this->assertThrows(function () use ($ledger) {
            $ledger->batch(function () {
                $this->sale();
                config(['invoicing.archive' => $this->directory.'/logo.svg']);
                $this->credit();
            });
        }, InvoicingException::class);
        $states = DB::connection('ledger')->table('fiscal_document_state');
        self::assertSame(2, $states->count());
        self::assertNull((clone $states)->where('number', 2)->value('completed_at'));

        config(['invoicing.archive' => $archive]);
        $number = Invoicing::batch(function () {
            self::assertSame('0000000001', $this->sale()['number']);
            self::assertSame('0000000002', $this->credit()['number']);
            $this->assertThrows(fn () => DB::connection('ledger')->transaction(fn () => $this->sale()), InvoicingException::class);

            return $this->sale(['invoiceRef' => 'order-2', 'eventRef' => 'payment-2'])['number'];
        });
        self::assertSame('0000000003', $number);
        self::assertSame(3, $states->whereNotNull('completed_at')->count());
        self::assertStringEqualsFile($archive.'/0000000002.pdf', Invoicing::pdf(42, '0000000002'));
        self::assertSame('0000000002', $this->credit()['number']);
    }

    public function test_presenter_runs_per_sale_and_an_explicit_presentation_takes_precedence(): void
    {
        $this->app->bind(InvoicePresenter::class, fn () => new class implements InvoicePresenter
        {
            public function present(array $sale): InvoicePresentation
            {
                return new InvoicePresentation(name: 'Store '.$sale['accountId'], language: 'fr');
            }
        });

        $settings = config('invoicing');
        $first = $this->sale(['presentation' => ['name' => 'Untrusted']]);
        $other = $this->sale(['invoiceRef' => 'order-2', 'accountId' => 8]);
        self::assertSame('Store 42', $first['brand']['name']);
        self::assertSame('Store 8', $other['brand']['name']);
        self::assertSame('bg-fr', $other['format']['language']);
        $custom = $this->sale(['invoiceRef' => 'order-3'], new InvoicePresentation(
            name: 'Events', language: 'de', footer: 'events.test', format: ['accent' => '#225588'],
        ));
        self::assertSame('Events', $custom['brand']['name']);
        self::assertSame('events.test', $custom['brand']['footer']);
        self::assertSame('bg-de', $custom['format']['language']);
        self::assertSame('#225588', $custom['format']['accent']);
        self::assertSame($first['brand'], $this->credit()['brand']);
        self::assertSame($settings, config('invoicing'));
    }

    public function test_brands_share_a_series_and_credits_keep_the_original_presentation(): void
    {
        $logo = $this->directory.'/english.svg';
        file_put_contents($logo, '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="32"><rect width="32" height="32"/></svg>');
        config(['invoicing.language' => 'en', 'invoicing.brands' => [
            'fr' => [
                'language' => 'fr', 'name' => 'Exemple', 'footer' => 'exemple.test',
                'logo' => config('invoicing.brand.logo'), 'format' => ['accent' => '#112233'],
            ],
            'en' => ['language' => 'en', 'name' => 'Example', 'footer' => 'example.test', 'logo' => $logo],
        ]]);
        $settings = config('invoicing');
        self::assertSame(0, Artisan::call('invoicing:check'));
        $first = $this->sale(['brand' => 'fr']);
        $second = $this->sale(['brand' => 'en', 'language' => 'de', 'invoiceRef' => 'order-2', 'eventRef' => 'payment-2']);

        self::assertSame($settings, config('invoicing'));
        self::assertSame('0000000001', $first['number']);
        self::assertSame('fr', $first['brand']['key']);
        self::assertSame('Exemple', $first['brand']['name']);
        self::assertSame('exemple.test', $first['brand']['footer']);
        self::assertMatchesRegularExpression('/^[a-f0-9]{64}$/', $first['brand']['logoSha256']);
        foreach (['logo', 'svg', 'png', 'wordmark'] as $field) {
            self::assertArrayNotHasKey($field, $first['brand']);
        }
        self::assertSame('bg-fr', $first['format']['language']);
        self::assertSame('#112233', $first['format']['accent']);
        self::assertSame('0000000002', $second['number']);
        self::assertSame('en', $second['brand']['key']);
        self::assertSame('example.test', $second['brand']['footer']);
        self::assertNotSame($first['brand']['logoSha256'], $second['brand']['logoSha256']);
        self::assertSame('bg-de', $second['format']['language']);
        self::assertSame($settings['format']['accent'], $second['format']['accent']);

        config([
            'invoicing.brands.fr.name' => 'Nouveau', 'invoicing.brands.fr.footer' => 'nouveau.test',
            'invoicing.brands.fr.language' => 'en', 'invoicing.brands.fr.format.accent' => '#445566',
        ]);
        $updated = config('invoicing');
        $credit = $this->credit();
        self::assertSame($updated, config('invoicing'));
        self::assertSame('0000000003', $credit['number']);
        self::assertSame($first['number'], $credit['original']['number']);
        self::assertSame($first['brand'], $credit['brand']);
        self::assertSame($first['format'], $credit['format']);
    }

    public function test_only_configured_brand_keys_can_issue_an_invoice(): void
    {
        config(['invoicing.brands' => ['fr' => ['language' => 'fr'] + config('invoicing.brand')]]);
        $this->assertThrows(fn () => $this->sale(), InvoicingException::class);
        $this->assertThrows(fn () => $this->sale(['brand' => 'unknown']), InvoicingException::class);
        $custom = ['key' => 'fr', 'logo' => config('invoicing.brand.logo')];
        $this->assertThrows(fn () => $this->sale(['brand' => $custom]), InvoicingException::class);
        self::assertFalse(FiscalDocument::query()->exists());
        self::assertSame('0000000001', $this->sale(['brand' => 'fr'])['number']);
    }

    public function test_model_cannot_write_even_without_events(): void
    {
        $this->expectException(LogicException::class);
        (new FiscalDocument)->saveQuietly();
    }

    public function test_artisan_exports_only_the_csv(): void
    {
        self::assertSame(0, Artisan::call('invoicing:check'));
        $sale = $this->sale();
        $month = Carbon::createFromTimestamp($sale['issuedAt'], 'Europe/Sofia')->format('Y-m');
        self::assertSame(0, Artisan::call('invoicing:journal', ['month' => $month]));
        $csv = Artisan::output();
        self::assertStringContainsString('test;invoice;0000000001;', $csv);
        self::assertSame(Invoicing::journal($month), $csv);
        self::assertSame(0, Artisan::call('invoicing:vat', ['quarter' => '2026-Q3']));
        self::assertSame(Invoicing::vat('2026-Q3'), Artisan::output());
    }

    public function test_migration_rolls_back_an_empty_ledger(): void
    {
        foreach (['invoicing-config', 'invoicing-migrations'] as $tag) {
            $paths = InvoicingServiceProvider::pathsToPublish(InvoicingServiceProvider::class, $tag);
            self::assertNotEmpty($paths);
            foreach (array_keys($paths) as $path) {
                self::assertFileExists($path);
            }
        }
        self::assertFalse(Schema::hasTable('fiscal_documents'));
        self::assertTrue(Schema::connection('ledger')->hasTable('fiscal_documents'));
        self::assertSame(0, Artisan::call('migrate:rollback'));
        self::assertFalse(Schema::connection('ledger')->hasTable('fiscal_documents'));
        self::assertFalse(Schema::connection('ledger')->hasTable('fiscal_series'));
    }

    public function test_issuance_requires_a_committed_transaction(): void
    {
        $this->expectException(InvoicingException::class);
        $this->expectExceptionMessage('after the database transaction has committed');
        DB::connection('ledger')->transaction(fn () => $this->sale());
    }

    public function test_migration_refuses_to_drop_issued_documents(): void
    {
        $this->sale();
        $this->expectException(InvoicingException::class);
        $this->expectExceptionMessage('Cannot roll back a ledger containing issued documents.');
        Artisan::call('migrate:rollback');
    }
}
