<?php

declare(strict_types=1);

namespace Nivcoo\Invoicing\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use InvalidArgumentException;
use LogicException;

final class FiscalDocument extends Model
{
    protected $table = 'fiscal_documents';
    protected $primaryKey = 'number';
    public $incrementing = false;
    public $timestamps = false;
    protected $hidden = ['pdf'];

    protected $casts = [
        'number' => 'integer',
        'original_number' => 'integer',
        'issued_at' => 'immutable_datetime',
        'tax_point' => 'immutable_datetime',
        'net' => 'integer',
        'vat' => 'integer',
        'gross' => 'integer',
        'snapshot' => 'array',
    ];

    public function getConnectionName(): ?string
    {
        return parent::getConnectionName() ?? config('invoicing.connection');
    }

    public function scopeForAccount(Builder $query, string|int $accountId): Builder
    {
        $id = (string) $accountId;
        if ($id === '' || $id !== trim($id)) {
            throw new InvalidArgumentException('Invalid billing account identifier.');
        }

        return $query->where($this->qualifyColumn('account_id'), $id);
    }

    public function scopeInvoices(Builder $query): Builder
    {
        return $query->whereNull($this->qualifyColumn('original_number'));
    }

    public function scopeCreditNotes(Builder $query): Builder
    {
        return $query->whereNotNull($this->qualifyColumn('original_number'));
    }

    public function original(): BelongsTo
    {
        return $this->belongsTo(self::class, 'original_number');
    }

    public function credits(): HasMany
    {
        return $this->hasMany(self::class, 'original_number');
    }

    public function save(array $options = []): never
    {
        throw new LogicException('Fiscal documents are read-only.');
    }

    public function saveOrIgnore(array $options = [], array|string|null $uniqueBy = null): never
    {
        throw new LogicException('Fiscal documents are read-only.');
    }

    public function delete(): never
    {
        throw new LogicException('Fiscal documents are read-only.');
    }
}
