<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

final class HistoricalRates
{
    private array $taxPoints = [];

    private array $daily = [];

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
        $hour = intdiv($time, 3600);
        $this->taxPoints[$hour] = min($this->taxPoints[$hour] ?? $time, $time);
    }

    public function dailyDates(): array
    {
        return $this->daily;
    }

    public function prepare(?string $directory = null, bool $dryRun = false, bool $dailyRateFallback = false): array
    {
        $this->daily = [];
        if (! $this->taxPoints) {
            return [];
        }
        if ($directory !== null) {
            $directory = realpath($directory);
            if ($directory === false || ! is_dir($directory) || ! is_readable($directory)) {
                throw new InvoicingException('Cannot read the ECB release directory.');
            }
        }

        $result = $this->engine->run('historical-rates', [
            'taxPoints' => array_values($this->taxPoints),
            'directory' => $directory,
            'dryRun' => $dryRun,
            'dailyRateFallback' => $dailyRateFallback,
        ]);
        $this->daily = $result['daily'] ?? [];

        return $result['missing'];
    }
}
