<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\ServiceProvider;
use Nivcoo\Invoicing\Console\CheckCommand;
use Nivcoo\Invoicing\Console\CollectRatesCommand;
use Nivcoo\Invoicing\Console\JournalCommand;
use Nivcoo\Invoicing\Console\VatCommand;

final class InvoicingServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__.'/../config/invoicing.php', 'invoicing');
        $this->app->scoped(Invoicing::class);
    }

    public function boot(): void
    {
        if (! $this->app->runningInConsole()) {
            return;
        }

        $this->publishes([
            __DIR__.'/../config/invoicing.php' => config_path('invoicing.php'),
        ], 'invoicing-config');

        $migrations = __DIR__.'/../database/migrations';
        foreach (glob($migrations.'/*.php') as $file) {
            $published = database_path('migrations/'.basename($file));
            $this->publishes([$file => $published], 'invoicing-migrations');
            if (! is_file($published)) {
                $this->loadMigrationsFrom($file);
            }
        }

        $this->commands([CheckCommand::class, CollectRatesCommand::class, JournalCommand::class, VatCommand::class]);
        if ($this->app['config']->get('invoicing.seller.country') === 'BG') {
            $this->callAfterResolving(Schedule::class, static function (Schedule $schedule): void {
                $schedule->command('invoicing:collect-rates')->cron('0 17-22 * * *')
                    ->timezone('Europe/Sofia')->withoutOverlapping(10)->runInBackground();
            });
        }
    }
}
