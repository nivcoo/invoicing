<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Contracts;

use Nivcoo\Invoicing\InvoicePresentation;

interface InvoicePresenter
{
    public function present(array $sale): InvoicePresentation;
}
