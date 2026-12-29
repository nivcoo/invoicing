<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

use Closure;

final class ReceiptArchive
{
    public static function receipt(?string $directory, string $reference, ?Closure $render): string
    {
        if (! preg_match('/\A[A-Za-z0-9][A-Za-z0-9_-]{0,127}\z/', $reference)
            || preg_match('/\A(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])\z/i', $reference)) {
            throw new InvoicingException('Invalid receipt reference.');
        }
        if ($directory === null || str_contains($directory, "\0") || ! preg_match('~\A(?:/|[A-Za-z]:[\\\\/])~', $directory)) {
            throw new InvoicingException('Set an absolute path for the receipt archive.');
        }

        $directory = rtrim($directory, '/\\');
        if (is_link($directory) || (! is_dir($directory)
            && ($render === null || (! @mkdir($directory, 0700, true) && ! is_dir($directory))))) {
            throw new InvoicingException('Invalid receipt archive directory.');
        }

        $path = $directory.'/'.$reference.'.pdf';
        $existing = self::read($path);
        if ($existing !== null) {
            return $existing;
        }

        if ($render === null) {
            throw new InvoicingException('Receipt archive missing.');
        }
        if (! function_exists('link')) {
            throw new InvoicingException('Enable the PHP link function to archive payment receipts.');
        }
        $pdf = self::validate($render());
        $temporary = $directory.'/.'.bin2hex(random_bytes(16)).'.tmp';
        $file = @fopen($temporary, 'xb');
        if ($file === false) {
            throw new InvoicingException('Cannot create a temporary receipt.');
        }

        try {
            try {
                if (! @chmod($temporary, 0600) || @fwrite($file, $pdf) !== strlen($pdf) || ! @fsync($file)) {
                    throw new InvoicingException('Cannot write the receipt PDF.');
                }
            } finally {
                fclose($file);
            }

            $published = @link($temporary, $path);
            $stored = self::read($path);
            if ($stored === null || ($published && $stored !== $pdf)) {
                throw new InvoicingException('Cannot verify the archived receipt.');
            }

            return $stored;
        } finally {
            @unlink($temporary);
        }
    }

    private static function read(string $path): ?string
    {
        clearstatcache(true, $path);
        $entry = @lstat($path);
        if ($entry === false) {
            return null;
        }
        if (($entry['mode'] & 0170000) !== 0100000 || is_link($path)) {
            throw new InvoicingException('Invalid receipt archive entry.');
        }

        $file = @fopen($path, 'rb');
        if ($file === false) {
            throw new InvoicingException('Cannot read the archived receipt.');
        }
        try {
            $opened = fstat($file);
            if (! $opened || $entry['dev'] !== $opened['dev'] || $entry['ino'] !== $opened['ino']) {
                throw new InvoicingException('The receipt archive entry changed.');
            }
            $pdf = @stream_get_contents($file);
            if ($pdf === false || strlen($pdf) !== $entry['size']) {
                throw new InvoicingException('Incomplete receipt PDF.');
            }

            return self::validate($pdf);
        } finally {
            fclose($file);
        }
    }

    private static function validate(mixed $pdf): string
    {
        if (! is_string($pdf) || ! str_starts_with($pdf, '%PDF-') || ! str_ends_with(rtrim($pdf), '%%EOF')) {
            throw new InvoicingException('Invalid receipt PDF.');
        }

        return $pdf;
    }
}
