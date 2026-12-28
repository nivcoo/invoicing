<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Console;

use Illuminate\Console\Command;
use Nivcoo\Invoicing\Invoicing;

final class CollectRatesCommand extends Command
{
    protected $signature = 'invoicing:collect-rates';
    protected $description = 'Collect the latest available ECB exchange rates';

    public function handle(Invoicing $invoicing): int
    {
        $invoicing->collectRates();

        return self::SUCCESS;
    }
}
