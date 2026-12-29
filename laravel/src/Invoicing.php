<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

use Closure;
use Illuminate\Http\Response;
use Nivcoo\Invoicing\Contracts\InvoicePresenter;

final class Invoicing
{
    public function __construct(
        private readonly Engine $engine,
        private readonly ?InvoicePresenter $presenter = null,
    ) {}

    public function batch(callable $callback): mixed
    {
        return $this->engine->batch($callback);
    }

    public function invoice(array $sale, ?InvoicePresentation $presentation = null): array
    {
        $sale['presentation'] = $presentation ?? $this->presenter?->present($sale);

        return $this->engine->run('invoice', $sale);
    }

    public function credit(array $adjustment): array
    {
        return $this->engine->run('credit', $adjustment);
    }

    public function receipt(string $reference, Closure $render): string
    {
        return $this->engine->receipt($reference, $render);
    }

    public function settle(string|int $accountId, string $invoiceRef, string $status): void
    {
        $this->engine->run('settle', [
            'accountId' => (string) $accountId, 'invoiceRef' => $invoiceRef, 'status' => $status,
        ]);
    }

    public function history(string|int $accountId, ?string $cursor = null, int $limit = 20, int $offset = 0): array
    {
        $data = ['accountId' => (string) $accountId, 'limit' => $limit, 'offset' => $offset];
        if ($cursor !== null) {
            $data['cursor'] = $cursor;
        }

        return $this->engine->run('history', $data);
    }

    public function pdf(string|int $accountId, string $number): string
    {
        return $this->readPdf($accountId, ['number' => $number]);
    }

    public function invoicePdf(string|int $accountId, string $invoiceRef): string
    {
        return $this->readPdf($accountId, ['invoiceRef' => $invoiceRef]);
    }

    public function download(string|int $accountId, string $number): Response
    {
        return new Response($this->pdf($accountId, $number), 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => 'attachment; filename="invoice-'.$number.'.pdf"',
            'Cache-Control' => 'private, no-store',
            'X-Content-Type-Options' => 'nosniff',
        ]);
    }

    public function journal(string $month): string
    {
        return $this->engine->run('journal', ['month' => $month])['csv'];
    }

    public function vat(string $quarter): string
    {
        return $this->engine->run('vat', ['quarter' => $quarter])['csv'];
    }

    public function collectRates(): void
    {
        $this->engine->run('collect-rates');
    }

    public function check(): void
    {
        $this->engine->run('check');
    }

    private function readPdf(string|int $accountId, array $reference): string
    {
        $result = $this->engine->run('pdf', ['accountId' => (string) $accountId] + $reference);
        $pdf = base64_decode($result['base64'], true);
        if ($pdf === false || ! str_starts_with($pdf, '%PDF-')) {
            throw new InvoicingException('Invalid PDF returned by the invoicing engine.');
        }

        return $pdf;
    }
}
