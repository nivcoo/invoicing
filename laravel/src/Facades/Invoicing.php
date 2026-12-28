<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Facades;

use Illuminate\Support\Facades\Facade;

final class Invoicing extends Facade
{
    protected static function getFacadeAccessor(): string
    {
        return \Nivcoo\Invoicing\Invoicing::class;
    }
}
