<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Tests;

use Illuminate\Filesystem\Filesystem;
use Illuminate\Support\Carbon;
use Illuminate\Support\Facades\Artisan;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use LogicException;
use Nivcoo\Invoicing\Facades\Invoicing;
use Nivcoo\Invoicing\InvoicingException;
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

    private function sale(): array
    {
        return Invoicing::invoice([
            'accountId' => 42, 'invoiceRef' => 'order-1', 'eventRef' => 'payment-1', 'status' => 'paid',
            'customer' => ['name' => 'Buyer', 'address' => '2 Example Street, Sofia', 'country' => 'BG'],
            'currency' => 'eur', 'taxReason' => 'standard', 'taxPoint' => 1782864000, 'language' => 'fr',
            'lines' => [['kind' => 'services', 'description' => 'Abonnement', 'quantity' => 1, 'unitGross' => 600, 'rate' => 20]],
        ]);
    }

    public function test_sale_and_credit_share_the_same_archive_and_ledger(): void
    {
        $sale = $this->sale();
        self::assertSame('0000000001', $sale['number']);
        self::assertSame($sale, $this->sale());
        $credit = Invoicing::credit([
            'accountId' => 42, 'invoiceRef' => 'order-1', 'eventRef' => 'refund-1', 'source' => 'credit-1',
            'taxPoint' => 1782867600, 'amount' => 240, 'reason' => 'Remboursement partiel',
        ]);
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
