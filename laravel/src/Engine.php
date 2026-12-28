<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

use Illuminate\Contracts\Config\Repository;
use Illuminate\Database\Connection;
use Illuminate\Database\DatabaseManager;
use Illuminate\Process\Factory;
use JsonException;
use PDO;
use Symfony\Component\Process\Exception\ExceptionInterface;

final class Engine
{
    public function __construct(
        private readonly Repository $config,
        private readonly DatabaseManager $database,
        private readonly Factory $process,
    ) {}

    public function run(string $command, array $data = []): array
    {
        $options = $this->config->get('invoicing');
        $connection = $this->database->connection($options['connection']);
        if ($connection->getTablePrefix() !== '') {
            throw new InvoicingException('Select a database connection without a table prefix.');
        }

        $environment = [];
        if ($command === 'schema') {
            $data['driver'] = $connection->getDriverName();
        } else {
            if ($connection->transactionLevel() > 0) {
                throw new InvoicingException('Run invoicing after the database transaction has committed.');
            }
            $environment = $this->environment($connection, $options['mysql_tls']);
        }

        if (is_int($data['accountId'] ?? null)) {
            $data['accountId'] = (string) $data['accountId'];
        }
        $data['config'] = $this->settings($options, $command, $data['language'] ?? $options['language']);
        unset($data['language']);
        try {
            $result = $this->process->timeout($options['timeout'])
                ->env($environment)
                ->input(json_encode($data, JSON_THROW_ON_ERROR))
                ->run([$options['node'], __DIR__.'/../../runtime/invoicing.mjs', $command]);

            if ($result->failed()) {
                $message = json_decode($result->errorOutput(), true)['error'] ?? null;
                throw new InvoicingException($message ?? 'Could not run the invoicing engine. Check Node.js and the database connection.');
            }

            return json_decode($result->output(), true, flags: JSON_THROW_ON_ERROR);
        } catch (ExceptionInterface|JsonException $exception) {
            throw new InvoicingException('The invoicing engine did not complete successfully.', previous: $exception);
        }
    }

    private function settings(array $options, string $command, string $language): array
    {
        $settings = [
            'seller' => $options['seller'],
            'test' => $options['test'],
            'provider' => $options['provider'],
            'firstNumber' => $options['first_number'],
            'numbering' => (object) array_filter($options['numbering'], static fn ($value) => $value !== null),
        ];
        if (! in_array($command, ['invoice', 'credit', 'check'], true)) {
            return $settings;
        }

        $brand = array_filter($options['brand'], static fn ($value) => $value !== null);
        $logo = $brand['logo'] ?? '';
        if (! is_file($logo) || ! is_readable($logo)) {
            throw new InvoicingException('Set invoicing.brand.logo to a readable PNG or SVG file.');
        }
        unset($brand['logo']);
        $bytes = file_get_contents($logo);
        if (strtolower(pathinfo($logo, PATHINFO_EXTENSION)) === 'svg') {
            $brand['svg'] = $bytes;
        } else {
            $brand['png'] = base64_encode($bytes);
        }
        $settings['brand'] = $brand;
        $settings['language'] = $language;
        $settings['format'] = (object) $options['format'];
        if ($options['archive'] !== null) {
            $settings['archive'] = $options['archive'];
        }

        return $settings;
    }

    private function environment(Connection $connection, bool $tls): array
    {
        $driver = $connection->getDriverName();
        $name = $connection->getDatabaseName();
        if ($driver === 'sqlite') {
            $path = realpath($name);
            if ($path === false || ! is_file($path)) {
                throw new InvoicingException('The SQLite ledger requires a persistent database file.');
            }

            return ['INVOICING_DATABASE_URL' => $path];
        }
        if (! in_array($driver, ['mysql', 'mariadb'], true)) {
            throw new InvoicingException('Invoicing requires MySQL, MariaDB or SQLite.');
        }

        $config = $connection->getConfig();
        $host = $config['host'] ?? 'localhost';
        if (! is_string($host)) {
            throw new InvoicingException('Select a single database writer for the ledger.');
        }
        if (filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV6)) {
            $host = '['.$host.']';
        }
        $url = sprintf('mysql://%s:%s@%s:%d/%s',
            rawurlencode($config['username']), rawurlencode($config['password'] ?? ''),
            $host, $config['port'] ?? 3306, rawurlencode($name),
        );
        $ca = PHP_VERSION_ID >= 80400 ? \Pdo\Mysql::ATTR_SSL_CA : PDO::MYSQL_ATTR_SSL_CA;

        return [
            'INVOICING_DATABASE_URL' => $url,
            'INVOICING_MYSQL_TLS' => $tls ? 'true' : 'false',
            'INVOICING_MYSQL_CA' => $config['options'][$ca] ?? false,
            'INVOICING_MYSQL_SOCKET' => $config['unix_socket'] ?? false,
        ];
    }
}
