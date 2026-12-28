<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Console;

use Illuminate\Console\Command;
use Nivcoo\Invoicing\Invoicing;

final class CheckCommand extends Command
{
    protected $signature = 'invoicing:check';
    protected $description = 'Check the invoicing configuration and ledger';

    public function handle(Invoicing $invoicing): int
    {
        $invoicing->check();
        $this->info('Invoicing checks passed.');

        return self::SUCCESS;
    }
}
