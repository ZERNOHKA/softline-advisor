import { ArrowLeft, ArrowRight, Search } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { api, friendlyError, type SearchResult } from "./api";
import { ProductCard } from "./ProductCard";

export function Catalog({
  initialQuery,
  back,
}: {
  initialQuery: string;
  back: () => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [results, setResults] = useState<SearchResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function search(q: string, page: number) {
    if (inFlight.current || !q.trim()) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      setResults(await api.search(q.trim(), page));
    } catch (e) {
      setError(e);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void search(query, 1);
  }
  return (
    <section className="panel catalog-page">
      <div className="panel-heading">
        <h2>Каталог</h2>
        <p>Поиск по снимку каталога без языковой модели.</p>
      </div>
      <div className="catalog-content">
        <form className="catalog-search" onSubmit={submit}>
          <label htmlFor="catalog-query">Название или артикул</label>
          <div>
            <input
              id="catalog-query"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={256}
              placeholder="Например, L16-02SWS701"
            />
            <button
              className="button primary"
              type="submit"
              disabled={busy || !query.trim()}
            >
              <Search size={18} aria-hidden />
              Найти в каталоге
            </button>
          </div>
        </form>
        {busy && (
          <p className="muted" role="status">
            Ищем в каталоге…
          </p>
        )}
        {!!error && (
          <p className="inline-error" role="alert">
            {friendlyError(error)}
          </p>
        )}
        {!busy && results && !results.items.length && (
          <p role="status">
            Совпадений нет. Проверьте написание названия или артикула.
          </p>
        )}
        {results && results.items.length > 0 && (
          <>
            {results.appliedQuery &&
              results.query &&
              results.appliedQuery.toLowerCase() !==
                results.query.toLowerCase() && (
                <p className="muted small">
                  Показаны результаты по запросу «{results.appliedQuery}».
                </p>
              )}
            <div className="catalog-results">
              {results.items.map((product) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  disabled={busy}
                />
              ))}
            </div>
            {(results.page > 1 || results.hasMore) && (
              <div className="pagination" aria-label="Страницы каталога">
                <button
                  className="button secondary"
                  disabled={busy || results.page <= 1}
                  onClick={() =>
                    void search(results.query ?? query, results.page - 1)
                  }
                >
                  <ArrowLeft size={16} aria-hidden />
                  Назад
                </button>
                <span>Страница {results.page}</span>
                <button
                  className="button secondary"
                  disabled={busy || !results.hasMore}
                  onClick={() =>
                    void search(results.query ?? query, results.page + 1)
                  }
                >
                  Далее
                  <ArrowRight size={16} aria-hidden />
                </button>
              </div>
            )}
          </>
        )}
        <button className="button text-button" onClick={back}>
          <ArrowLeft size={17} aria-hidden />
          Вернуться к консультанту
        </button>
      </div>
    </section>
  );
}
