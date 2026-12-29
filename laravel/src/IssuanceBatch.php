<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing;

use Illuminate\Process\Factory;
use Illuminate\Process\FakeInvokedProcess;
use Illuminate\Process\InvokedProcess;
use SensitiveParameter;
use Symfony\Component\Process\InputStream;

final class IssuanceBatch
{
    private InvokedProcess|FakeInvokedProcess|null $process = null;
    private InputStream $input;
    private array $runtime;
    private array $environment;
    private int $remaining = 0;

    public function __construct(private readonly Factory $factory) {}

    public function run(
        array $runtime,
        #[SensitiveParameter] array $environment,
        string $command,
        #[SensitiveParameter] array $data,
        int $timeout,
    ): array {
        $request = json_encode(['command' => $command, 'input' => $data], JSON_THROW_ON_ERROR);
        if ($this->process && (! $this->remaining || $runtime !== $this->runtime || $environment !== $this->environment)) {
            $this->close();
        }
        $deadline = hrtime(true) + $timeout * 1_000_000_000;
        if (! $this->process) {
            $this->runtime = $runtime;
            $this->environment = $environment;
            $this->input = new InputStream;
            $this->process = $this->factory->forever()->env($environment)
                ->input($this->input)->start([...$runtime, $command === 'receipt' ? 'receipt-batch' : 'batch']);
            $this->remaining = 256;
        }

        $this->remaining--;
        $completed = false;
        try {
            $this->input->write($request."\n");
            $line = '';
            do {
                $running = $this->process->running();
                $line .= $this->process->latestOutput();
                if (str_ends_with($line, "\n")) {
                    $response = json_decode($line, true, flags: JSON_THROW_ON_ERROR);
                    if (! is_array($response['result'] ?? null)) {
                        throw new InvoicingException($response['error'] ?? 'Invalid invoicing engine response.');
                    }
                    $completed = true;

                    return $response['result'];
                }
                if (! $running) {
                    throw new InvoicingException('The invoicing engine stopped before completing the document.');
                }
                usleep(2000);
            } while (hrtime(true) < $deadline);

            throw new InvoicingException('The invoicing engine timed out while issuing a document.');
        } finally {
            if (! $completed) {
                $this->process->stop(0);
                $this->process = null;
            }
        }
    }

    public function close(): void
    {
        if (! $this->process) {
            return;
        }
        $process = $this->process;
        $this->process = null;
        $this->input->close();
        $deadline = hrtime(true) + 500_000_000;
        while ($process->running() && hrtime(true) < $deadline) {
            usleep(2000);
        }
        if ($process->running()) {
            $process->stop(0);
        }
    }
}
