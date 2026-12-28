<?php

declare(strict_types=1);

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;
use Nivcoo\Invoicing\Engine;
use Nivcoo\Invoicing\InvoicingException;

return new class extends Migration
{
    public function getConnection(): ?string
    {
        return config('invoicing.connection');
    }

    public function up(): void
    {
        $connection = DB::connection($this->getConnection());
        $schema = app(Engine::class)->run('schema');
        foreach ($schema['statements'] as $statement) {
            $connection->unprepared($statement);
        }
        $connection->insert($schema['seed']['sql'], $schema['seed']['bindings']);
    }

    public function down(): void
    {
        $connection = DB::connection($this->getConnection());
        if ($connection->table('fiscal_documents')->useWritePdo()->exists()) {
            throw new InvoicingException('Cannot roll back a ledger containing issued documents.');
        }
        $schema = $connection->getSchemaBuilder();
        foreach (['fiscal_document_state', 'fiscal_ecb_publications', 'fiscal_documents', 'fiscal_series'] as $table) {
            $schema->drop($table);
        }
    }
};
