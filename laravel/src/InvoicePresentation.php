<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

final readonly class InvoicePresentation
{
    public function __construct(
        public ?string $brand = null,
        public ?string $language = null,
        public ?string $name = null,
        public ?string $footer = null,
        public ?array $format = null,
    ) {}
}
