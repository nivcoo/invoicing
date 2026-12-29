<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

use Closure;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Database\Connection;
use Illuminate\Database\DatabaseManager;
use Illuminate\Process\Factory;
use JsonException;
use PDO;
use Symfony\Component\Process\Exception\ExceptionInterface;

final class Engine
{
    private ?IssuanceBatch $batch = null;
    private ?IssuanceBatch $receiptBatch = null;

    public function __construct(
        private readonly Repository $config,
        private readonly DatabaseManager $database,
        private readonly Factory $process,
    ) {}

    public function batch(callable $callback): mixed
    {
        if ($this->batch !== null) {
            return $callback();
        }

        $batch = $this->batch = new IssuanceBatch($this->process);
        $receipts = $this->receiptBatch = new IssuanceBatch($this->process);
        try {
            return $callback();
        } finally {
            $this->batch = $this->receiptBatch = null;
            try {
                $batch->close();
            } finally {
                $receipts->close();
            }
        }
    }

    public function receipt(string $reference, ?Closure $render = null): string
    {
        return ReceiptArchive::receipt($this->config->get('invoicing.receipt_archive'), $reference, $render);
    }

    public function run(string $command, array $data = []): array
    {
        $options = $this->config->get('invoicing');
        $batch = $this->batch;
        if ($command === 'receipt') {
            $batch = $this->receiptBatch;
            $environment = $this->receiptEnvironment();
        } else {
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
        }

        if (is_int($data['accountId'] ?? null)) {
            $data['accountId'] = (string) $data['accountId'];
        }
        $data['config'] = $this->settings($options, $command);
        $runtime = [$options['node'], __DIR__.'/../../runtime/invoicing.mjs'];
        try {
            if ($batch !== null && $options['timeout'] > 0 && in_array($command, ['invoice', 'credit', 'receipt', 'render-invoice'], true)) {
                return $batch->run($runtime, $environment, $command, $data, $options['timeout']);
            }

            $result = $this->process->timeout($options['timeout'])
                ->env($environment)
                ->input(json_encode($data, JSON_THROW_ON_ERROR))
                ->run([...$runtime, $command]);

            if ($result->failed()) {
                $message = json_decode($result->errorOutput(), true)['error'] ?? null;
                throw new InvoicingException($message ?? 'Could not run the invoicing engine. Check Node.js and the database connection.');
            }

            return json_decode($result->output(), true, flags: JSON_THROW_ON_ERROR);
        } catch (ExceptionInterface|JsonException $exception) {
            throw new InvoicingException('The invoicing engine did not complete successfully.', previous: $exception);
        }
    }

    private function settings(array $options, string $command): array
    {
        $settings = [
            'seller' => $options['seller'],
            'test' => $options['test'],
            'provider' => $options['provider'],
            'firstNumber' => $options['first_number'],
            'numbering' => (object) array_filter($options['numbering'], static fn ($value) => $value !== null),
        ];
        if (! in_array($command, ['invoice', 'credit', 'check', 'receipt', 'render-invoice'], true)) {
            return $settings;
        }

        $settings['brand'] = $options['brand'];
        $settings['brands'] = (object) ($options['brands'] ?? []);
        $settings['language'] = $options['language'];
        $settings['format'] = (object) $options['format'];
        if ($command === 'receipt' || $command === 'render-invoice') {
            return $settings;
        }
        $archive = $command === 'credit' ? ($options['credit_archive'] ?? $options['archive']) : $options['archive'];
        if ($archive !== null) {
            $settings['archive'] = $archive;
        }

        return $settings;
    }

    private function receiptEnvironment(): array
    {
        $environment = [];
        foreach (array_keys(getenv() + $_ENV + $_SERVER) as $key) {
            if (preg_match('/^(DB_|DATABASE_|MYSQL_|MARIADB_|INVOICING_DATABASE_|INVOICING_MYSQL_)/i', (string) $key)) {
                $environment[$key] = false;
            }
        }

        return $environment;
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
