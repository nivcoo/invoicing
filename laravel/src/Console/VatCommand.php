<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Console;

use Illuminate\Console\Command;
use Nivcoo\Invoicing\Invoicing;
use Symfony\Component\Console\Output\OutputInterface;

final class VatCommand extends Command
{
    protected $signature = 'invoicing:vat {quarter : Reporting quarter in YYYY-Qn format}';
    protected $description = 'Export the quarterly EU VAT report as CSV';

    public function handle(Invoicing $invoicing): int
    {
        $csv = $invoicing->vat($this->argument('quarter'));
        $this->output->write($csv, false, OutputInterface::OUTPUT_RAW);

        return self::SUCCESS;
    }
}
