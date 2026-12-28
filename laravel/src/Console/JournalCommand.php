<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Console;

use Illuminate\Console\Command;
use Nivcoo\Invoicing\Invoicing;
use Symfony\Component\Console\Output\OutputInterface;

final class JournalCommand extends Command
{
    protected $signature = 'invoicing:journal {month : Reporting month in YYYY-MM format}';
    protected $description = 'Export the monthly sales journal as CSV';

    public function handle(Invoicing $invoicing): int
    {
        $csv = $invoicing->journal($this->argument('month'));
        $this->output->write($csv, false, OutputInterface::OUTPUT_RAW);

        return self::SUCCESS;
    }
}
