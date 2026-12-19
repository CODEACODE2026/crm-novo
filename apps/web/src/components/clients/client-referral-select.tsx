'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { listClientOptions, type ClientOption } from '../../lib/crm-api';

export const CLIENT_REFERRAL_SEARCH_DEBOUNCE_MS = 300;

interface ClientReferralSelectProps {
  value: string;
  onChange: (clientId: string, option?: ClientOption | null) => void;
  allowEmpty?: boolean;
  emptyLabel?: string;
  initialOption?: ClientOption | null;
  label?: string;
  placeholder?: string;
  excludedClientId?: string;
}

export function ClientReferralSelect({
  value,
  onChange,
  allowEmpty = true,
  emptyLabel = 'Sem indicação',
  initialOption = null,
  label = 'Indicado por',
  placeholder = 'Pesquisar cliente',
  excludedClientId,
}: ClientReferralSelectProps) {
  const [search, setSearch] = useState('');
  const [options, setOptions] = useState<ClientOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<ClientOption | null>(initialOption);
  const requestIdRef = useRef(0);

  const visibleOptions = useMemo(
    () => ensureSelectedOption(options, selected, value),
    [options, selected, value],
  );

  useEffect(() => {
    if (!value) {
      setSelected(null);
    } else if (initialOption?.id === value) {
      setSelected(initialOption);
    }
  }, [initialOption, value]);

  useEffect(() => {
    if (!search.trim()) {
      setOptions([]);
      setLoading(false);
      return undefined;
    }

    const requestId = requestIdRef.current + 1;
    requestIdRef.current = requestId;
    setLoading(true);

    return scheduleClientReferralSearch(
      search,
      listClientOptions,
      (items) => {
        if (requestIdRef.current === requestId) {
          setOptions(items.filter((item) => item.id !== excludedClientId));
        }
      },
      () => {
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      },
    );
  }, [excludedClientId, search]);

  function selectOption(option: ClientOption | null) {
    const nextState = resolveReferralSelection(option);

    setSelected(nextState.selected);
    setSearch(nextState.search);
    setOptions(nextState.options);
    setOpen(nextState.open);
    onChange(nextState.value, option);
  }

  return (
    <div className="client-referral-select">
      <div className="autocomplete-search-box">
        <div className="autocomplete-control">
          <Search aria-hidden="true" size={16} />
          <input
            aria-label={label}
            autoComplete="off"
            placeholder={selected ? selected.name : placeholder}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
          />
          {value ? (
            <button
              aria-label={`Limpar ${label.toLocaleLowerCase()}`}
              className="inline-icon-button"
              type="button"
              onClick={() => selectOption(null)}
            >
              <X aria-hidden="true" size={15} />
            </button>
          ) : null}
        </div>

        {open && (search.trim() || value) ? (
          <div className="autocomplete-menu">
            {allowEmpty ? (
              <button
                className="autocomplete-option"
                type="button"
                onClick={() => selectOption(null)}
              >
                <strong>{emptyLabel}</strong>
                <span>Não vincular cliente</span>
              </button>
            ) : null}

            {loading ? <div className="autocomplete-status">Carregando...</div> : null}

            {!loading && search.trim() && !visibleOptions.length ? (
              <div className="autocomplete-status">Nenhum cliente encontrado</div>
            ) : null}

            {!loading
              ? visibleOptions.map((option) => (
                  <button
                    key={option.id}
                    className="autocomplete-option"
                    type="button"
                    onClick={() => selectOption(option)}
                  >
                    <strong>{option.name}</strong>
                    <span>
                      {option.reference} ·{' '}
                      {formatPhoneForDisplay(option.phoneNormalized, option.phoneE164)}
                    </span>
                  </button>
                ))
              : null}
          </div>
        ) : null}
      </div>

      <div className="selected-referral">
        {selected ? (
          <>
            <strong>{selected.name}</strong>
            <span>
              {selected.reference} ·{' '}
              {formatPhoneForDisplay(selected.phoneNormalized, selected.phoneE164)}
            </span>
          </>
        ) : (
          <span>{emptyLabel}</span>
        )}
      </div>
    </div>
  );
}

export function ensureSelectedOption(
  options: ClientOption[],
  selected: ClientOption | null,
  value: string,
) {
  if (!selected || !value || options.some((option) => option.id === selected.id)) {
    return options;
  }

  return [selected, ...options];
}

export function resolveReferralSelection(option: ClientOption | null) {
  return {
    selected: option,
    value: option?.id ?? '',
    search: '',
    options: [],
    open: false,
  };
}

export function scheduleClientReferralSearch(
  search: string,
  fetcher: (search: string) => Promise<ClientOption[]>,
  onSuccess: (items: ClientOption[]) => void,
  onDone: () => void,
  delay = CLIENT_REFERRAL_SEARCH_DEBOUNCE_MS,
) {
  const term = search.trim();

  if (!term) {
    return undefined;
  }

  const timeout = globalThis.setTimeout(() => {
    fetcher(term)
      .then(onSuccess)
      .catch(() => onSuccess([]))
      .finally(onDone);
  }, delay);

  return () => globalThis.clearTimeout(timeout);
}

export function formatPhoneForDisplay(phoneNormalized: string, phoneE164?: string | null) {
  if (phoneE164?.startsWith('+')) {
    return phoneE164;
  }

  const digits = phoneNormalized.replace(/\D/g, '');
  if (!digits.startsWith('55')) return phoneNormalized;

  const local = digits.slice(2);

  if (local.length === 11) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 7)}-${local.slice(7)}`;
  }

  if (local.length === 10) {
    return `(${local.slice(0, 2)}) ${local.slice(2, 6)}-${local.slice(6)}`;
  }

  return phoneNormalized;
}

export const formatNormalizedBrazilPhone = formatPhoneForDisplay;
