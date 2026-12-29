<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

final class HistoricalRates
{
    private array $taxPoints = [];

    public function __construct(private readonly Engine $engine) {}

    public function includeSale(array $sale): void
    {
        $currency = $sale['currency'] ?? null;
        if ($currency === 'eur') {
            return;
        }
        $time = $sale['taxPoint'] ?? null;
        if (! in_array($currency, ['usd', 'gbp'], true) || ! is_int($time) || $time < 1) {
            throw new InvoicingException('Invalid currency or tax point for historical rates.');
        }
        $this->taxPoints[intdiv($time, 3600)] = $time;
    }

    public function prepare(?string $directory = null, bool $dryRun = false): array
    {
        if (! $this->taxPoints) {
            return [];
        }
        if ($directory !== null) {
            $directory = realpath($directory);
            if ($directory === false || ! is_dir($directory) || ! is_readable($directory)) {
                throw new InvoicingException('Cannot read the ECB release directory.');
            }
        }

        return $this->engine->run('historical-rates', [
            'taxPoints' => array_values($this->taxPoints),
            'directory' => $directory,
            'dryRun' => $dryRun,
        ])['missing'];
    }
}
