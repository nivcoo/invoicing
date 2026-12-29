<?php

return [
    'connection' => env('INVOICING_CONNECTION'),
    'node' => env('INVOICING_NODE', 'node'),
    'timeout' => (int) env('INVOICING_TIMEOUT', 60),
    'mysql_tls' => env('INVOICING_MYSQL_TLS', false),

    'provider' => env('INVOICING_PROVIDER', 'app'),
    'test' => env('INVOICING_TEST', true),
    'first_number' => (int) env('INVOICING_FIRST_NUMBER', 1),
    'numbering' => [
        'prefix' => env('INVOICING_PREFIX', ''),
        'minDigits' => env('INVOICING_MIN_DIGITS') !== null ? (int) env('INVOICING_MIN_DIGITS') : null,
    ],
    'archive' => env('INVOICING_ARCHIVE', storage_path('app/private/invoices')),
    'credit_archive' => env('INVOICING_CREDIT_ARCHIVE'),
    'receipt_archive' => env('INVOICING_RECEIPT_ARCHIVE'),

    'seller' => [
        'name' => env('INVOICING_SELLER_NAME'),
        'address' => env('INVOICING_SELLER_ADDRESS'),
        'country' => env('INVOICING_SELLER_COUNTRY'),
        'registration' => env('INVOICING_SELLER_REGISTRATION'),
        'vatId' => env('INVOICING_SELLER_VAT_ID'),
    ],
    'brands' => [],
    'brand' => [
        'name' => env('INVOICING_BRAND', env('APP_NAME')),
        'footer' => env('INVOICING_FOOTER', env('APP_NAME')),
        'logo' => env('INVOICING_LOGO', resource_path('images/invoice-logo.png')),
        'logoWidth' => null,
        'logoHeight' => null,
    ],
    'language' => env('INVOICING_LANGUAGE', env('APP_LOCALE', 'en')),
    'format' => [
        'accent' => env('INVOICING_ACCENT', '#f97316'),
        'pageSize' => 'A4',
        'dateFormat' => 'dmy',
    ],
];
