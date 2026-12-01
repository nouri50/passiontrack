import { useState, useEffect, useMemo } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { getCategories } from "../services/categoryService";
import {
  createSession,
  getSessions,
  getSession,
  previewFlightReport,
  uploadSessionAttachment,
} from "../services/sessionService";
import useToastStore from "../stores/toastStore";
import { getApiErrorMessage } from "../utils/apiError";
import "../styles/SessionForm.css";

function slugifyKey(label) {
  return label
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_|_$/g, "");
}

// "2026-11-30T22:27:02Z" (UTC) -> "2026-11-30T23:27" : heure locale du
// navigateur au format attendu par <input type="datetime-local">.
function isoToDatetimeLocal(iso) {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

// Champs remplis par un import (SimBit / FSHub) : propres à un vol précis,
// donc jamais recopiés quand on duplique une session.
const IMPORTED_DATA_KEYS = [
  "xp",
  "score",
  "landing_rate",
  "landing_gforce",
  "block_time",
  "flight_time",
  "departure",
  "arrival",
];

function SessionForm() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const duplicateId = searchParams.get("duplicate");
  const addToast = useToastStore((state) => state.addToast);
  const [categories, setCategories] = useState([]);
  const [categoryId, setCategoryId] = useState("");
  const [subcategory, setSubcategory] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [dateStart, setDateStart] = useState("");
  const [dateEnd, setDateEnd] = useState("");
  const [durationOverride, setDurationOverride] = useState(null);
  const [notes, setNotes] = useState("");
  const [extraData, setExtraData] = useState({});
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  // Export SimBit choisi dans le formulaire : lu pour pré-remplir les dates,
  // puis rattaché à la session une fois celle-ci créée.
  const [flightFile, setFlightFile] = useState(null);
  const [isReadingFile, setIsReadingFile] = useState(false);

  // Titres déjà utilisés dans la catégorie sélectionnée, pour l'autocomplétion
  // du champ Titre (évite de retaper des titres similaires d'une session à l'autre).
  const [pastSessions, setPastSessions] = useState([]);
  const [showTitleSuggestions, setShowTitleSuggestions] = useState(false);
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);

  useEffect(() => {
    async function load() {
      try {
        const data = await getCategories();
        setCategories(Array.isArray(data) ? data : []);

        // Duplication : préremplit le formulaire avec la session d'origine.
        // Dates, durée, notes, analyse, pièce jointe et données importées
        // ne sont pas recopiées (elles sont propres à chaque vol).
        if (duplicateId) {
          const source = await getSession(duplicateId);
          setCategoryId(String(source.category_id));
          setSubcategory(source.subcategory || "");
          setTitle(source.title || "");
          setDescription(source.description || "");

          const copiedData = { ...(source.data || {}) };
          IMPORTED_DATA_KEYS.forEach((key) => {
            delete copiedData[key];
          });
          setExtraData(copiedData);
        }
      } catch (err) {
        console.error(err);
      } finally {
        setIsLoading(false);
      }
    }
    load();
  }, [duplicateId]);

  useEffect(() => {
    if (!categoryId) {
      return;
    }

    let cancelled = false;

    async function loadPastSessions() {
      try {
        // Sans "page" : renvoie le tableau complet (comportement historique
        // de l'API), filtré côté serveur par catégorie. On ne s'en sert que
        // pour construire la liste de titres déjà utilisés.
        const data = await getSessions({ category_id: categoryId });
        if (!cancelled) {
          setPastSessions(Array.isArray(data) ? data : []);
        }
      } catch (err) {
        console.error(err);
      }
    }

    loadPastSessions();

    return () => {
      cancelled = true;
    };
  }, [categoryId]);

  const computedDuration = (() => {
    if (!dateStart || !dateEnd) return "";
    const start = new Date(dateStart);
    const end = new Date(dateEnd);
    const diffSeconds = Math.round((end - start) / 1000);
    return diffSeconds > 0 ? diffSeconds : "";
  })();

  const duration =
    durationOverride !== null ? durationOverride : computedDuration;

  const selectedCategory = categories.find(
    (c) => String(c.id) === String(categoryId),
  );
  const dynamicFields = Array.isArray(selectedCategory?.metadata?.fields)
    ? selectedCategory.metadata.fields
    : [];
  const dynamicUnits = Array.isArray(selectedCategory?.metadata?.units)
    ? selectedCategory.metadata.units
    : [];
  const dynamicTypes = Array.isArray(selectedCategory?.metadata?.types)
    ? selectedCategory.metadata.types
    : [];
  const dynamicOptions = Array.isArray(selectedCategory?.metadata?.options)
    ? selectedCategory.metadata.options
    : [];
  const subcategoryOptions = Array.isArray(
    selectedCategory?.metadata?.subcategories,
  )
    ? selectedCategory.metadata.subcategories
    : [];

  // Titres uniques déjà utilisés, filtrés par sous-catégorie quand une est
  // sélectionnée (sinon tous les titres de la catégorie). Le "if (!categoryId)"
  // remplace le reset qu'on faisait avant dans l'effet (setState synchrone
  // dans un effet non recommandé par React) : sans catégorie, on ignore
  // simplement pastSessions au lieu de le vider.
  const titleSuggestions = useMemo(() => {
    if (!categoryId) return [];
    const seen = new Set();
    const suggestions = [];
    for (const s of pastSessions) {
      if (subcategory && (s.subcategory || "") !== subcategory) continue;
      const value = (s.title || "").trim();
      if (!value || seen.has(value.toLowerCase())) continue;
      seen.add(value.toLowerCase());
      suggestions.push(value);
    }
    return suggestions;
  }, [pastSessions, subcategory, categoryId]);

  // Filtrées en plus par ce que l'utilisateur a déjà tapé.
  const filteredTitleSuggestions = useMemo(() => {
    const query = title.trim().toLowerCase();
    const base = query
      ? titleSuggestions.filter((value) => value.toLowerCase().includes(query))
      : titleSuggestions;
    return base.slice(0, 8);
  }, [titleSuggestions, title]);

  const handleCategoryChange = (value) => {
    setCategoryId(value);
    setSubcategory("");
    setExtraData({});
    setFlightFile(null);
  };

  const handleFlightFileChange = async (e) => {
    const input = e.target;
    const file = input.files?.[0] || null;

    if (!file) {
      setFlightFile(null);
      return;
    }

    setIsReadingFile(true);
    try {
      const preview = await previewFlightReport(file);
      const start = isoToDatetimeLocal(preview.departure_at);
      const end = isoToDatetimeLocal(preview.arrival_at);

      setFlightFile(file);

      if (start && end) {
        setDateStart(start);
        setDateEnd(end);
        // La durée repasse en calcul automatique à partir des deux dates.
        setDurationOverride(null);
        addToast(t("sessionForm.flightFileDatesFilled"), "success");
      } else {
        addToast(t("sessionForm.flightFileNoDates"), "error");
      }
    } catch (err) {
      input.value = "";
      setFlightFile(null);
      addToast(
        getApiErrorMessage(err, t, "sessionDetail.attachmentErrorGeneric"),
        "error",
      );
    } finally {
      setIsReadingFile(false);
    }
  };

  const handleExtraChange = (fieldLabel, value) => {
    const key = slugifyKey(fieldLabel);
    setExtraData((prev) => ({ ...prev, [key]: value }));
  };

  const handleTitleFocus = () => {
    setShowTitleSuggestions(true);
    setActiveSuggestionIndex(-1);
  };

  const handleTitleBlur = () => {
    // Petit délai pour laisser le clic sur une suggestion se déclencher
    // avant la fermeture (le blur arrive avant le click sur certains
    // navigateurs) ; le onMouseDown de la suggestion couvre le cas normal.
    window.setTimeout(() => setShowTitleSuggestions(false), 150);
  };

  const handleSelectSuggestion = (value) => {
    setTitle(value);
    setShowTitleSuggestions(false);
    setActiveSuggestionIndex(-1);
  };

  const handleTitleKeyDown = (e) => {
    if (!showTitleSuggestions || filteredTitleSuggestions.length === 0) {
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveSuggestionIndex((prev) =>
        prev < filteredTitleSuggestions.length - 1 ? prev + 1 : 0,
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveSuggestionIndex((prev) =>
        prev > 0 ? prev - 1 : filteredTitleSuggestions.length - 1,
      );
    } else if (e.key === "Enter" && activeSuggestionIndex >= 0) {
      e.preventDefault();
      handleSelectSuggestion(filteredTitleSuggestions[activeSuggestionIndex]);
    } else if (e.key === "Escape") {
      setShowTitleSuggestions(false);
    }
  };

  const handleSubmit = async (e) => {
    e.preventDefault();

    if (!categoryId || !title || !dateStart || !dateEnd) {
      addToast(t("sessionForm.errorRequired"), "error");
      return;
    }

    setIsSubmitting(true);
    try {
      const payload = {
        category_id: Number(categoryId),
        subcategory: subcategory || null,
        title,
        description: description || null,
        date_start: dateStart.replace("T", " ") + ":00",
        date_end: dateEnd.replace("T", " ") + ":00",
        duration: duration ? Number(duration) : null,
        notes: notes || null,
        data: extraData,
      };

      const session = await createSession(payload);

      // La session existe : on y rattache l'export SimBit. En cas d'échec
      // la session reste créée, le fichier peut être réimporté depuis sa page.
      if (flightFile) {
        try {
          await uploadSessionAttachment(session.id, flightFile);
        } catch (uploadErr) {
          addToast(
            getApiErrorMessage(
              uploadErr,
              t,
              "sessionDetail.attachmentErrorGeneric",
            ),
            "error",
          );
        }
      }

      addToast(t("sessionForm.successCreated"), "success");
      navigate(`/sessions/${session.id}`);
    } catch (err) {
      addToast(getApiErrorMessage(err, t, "sessionForm.errorGeneric"), "error");
    } finally {
      setIsSubmitting(false);
    }
  };

  const renderDynamicField = (field, index) => {
    const key = slugifyKey(field);
    const type = dynamicTypes[index] || "text";
    const unit = dynamicUnits[index];
    const options = Array.isArray(dynamicOptions[index])
      ? dynamicOptions[index]
      : [];

    if (type === "boolean") {
      return (
        <div
          className="session-form-field session-form-field--checkbox"
          key={field}
        >
          <label
            htmlFor={`extra-${field}`}
            className="session-form-checkbox-label"
          >
            <input
              id={`extra-${field}`}
              type="checkbox"
              checked={extraData[key] === true || extraData[key] === "true"}
              onChange={(e) => handleExtraChange(field, e.target.checked)}
            />
            {field}
          </label>
        </div>
      );
    }

    if (type === "select") {
      return (
        <div className="session-form-field" key={field}>
          <label htmlFor={`extra-${field}`}>{field}</label>
          <select
            id={`extra-${field}`}
            value={extraData[key] || ""}
            onChange={(e) => handleExtraChange(field, e.target.value)}
          >
            <option value="">{t("sessionForm.selectPlaceholder")}</option>
            {options.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </div>
      );
    }

    return (
      <div className="session-form-field" key={field}>
        <label htmlFor={`extra-${field}`}>
          {field}
          {unit ? ` (${unit})` : ""}
        </label>
        <input
          id={`extra-${field}`}
          type={type === "number" ? "number" : "text"}
          value={extraData[key] || ""}
          onChange={(e) => handleExtraChange(field, e.target.value)}
        />
      </div>
    );
  };

  if (isLoading) {
    return <div className="session-form-loading">{t("common.loading")}</div>;
  }

  return (
    <div className="session-form-page">
      <h1 className="session-form-title">{t("sessionForm.newSessionTitle")}</h1>

      <form onSubmit={handleSubmit} className="session-form-card">
        <div className="session-form-field">
          <label htmlFor="category">{t("sessionForm.category")}</label>
          <select
            id="category"
            value={categoryId}
            onChange={(e) => handleCategoryChange(e.target.value)}
            required
          >
            <option value="">{t("sessionForm.selectCategory")}</option>
            {categories.map((cat) => (
              <option key={cat.id} value={cat.id}>
                {cat.name}
              </option>
            ))}
          </select>
        </div>

        {subcategoryOptions.length > 0 && (
          <div className="session-form-field">
            <label htmlFor="subcategory">{t("sessionForm.subcategory")}</label>
            <select
              id="subcategory"
              value={subcategory}
              onChange={(e) => setSubcategory(e.target.value)}
            >
              <option value="">{t("sessionForm.noneOrOther")}</option>
              {subcategoryOptions.map((sub) => (
                <option key={sub} value={sub}>
                  {sub}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="session-form-field session-form-field--autocomplete">
          <label htmlFor="title">{t("sessionForm.titleLabel")}</label>
          <input
            id="title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onFocus={handleTitleFocus}
            onBlur={handleTitleBlur}
            onKeyDown={handleTitleKeyDown}
            autoComplete="off"
            required
          />
          {showTitleSuggestions && filteredTitleSuggestions.length > 0 && (
            <ul
              className="session-form-suggestions"
              role="listbox"
              aria-label={t("sessionForm.titleSuggestionsLabel")}
            >
              {filteredTitleSuggestions.map((value, index) => (
                <li
                  key={value}
                  role="option"
                  aria-selected={index === activeSuggestionIndex}
                  className={
                    "session-form-suggestion" +
                    (index === activeSuggestionIndex
                      ? " session-form-suggestion--active"
                      : "")
                  }
                  onMouseDown={() => handleSelectSuggestion(value)}
                  onMouseEnter={() => setActiveSuggestionIndex(index)}
                >
                  {value}
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="session-form-field">
          <label htmlFor="description">{t("sessionForm.description")}</label>
          <textarea
            id="description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
          />
        </div>

        {selectedCategory?.slug === "aviation" && (
          <div className="session-form-field">
            <label htmlFor="flight_file">{t("sessionForm.flightFile")}</label>
            <input
              id="flight_file"
              type="file"
              accept=".xlsx"
              onChange={handleFlightFileChange}
              disabled={isReadingFile}
            />
            <small className="session-form-hint">
              {isReadingFile
                ? t("sessionForm.flightFileReading")
                : t("sessionForm.flightFileHint")}
            </small>
          </div>
        )}

        <div className="session-form-row">
          <div className="session-form-field">
            <label htmlFor="date_start">{t("sessionForm.dateStart")}</label>
            <input
              id="date_start"
              type="datetime-local"
              value={dateStart}
              onChange={(e) => setDateStart(e.target.value)}
              required
            />
          </div>

          <div className="session-form-field">
            <label htmlFor="date_end">{t("sessionForm.dateEnd")}</label>
            <input
              id="date_end"
              type="datetime-local"
              value={dateEnd}
              onChange={(e) => setDateEnd(e.target.value)}
              required
            />
          </div>
        </div>

        <div className="session-form-field">
          <label htmlFor="duration">{t("sessionForm.duration")}</label>
          <input
            id="duration"
            type="number"
            value={duration}
            onChange={(e) => setDurationOverride(e.target.value)}
            placeholder={t("sessionForm.durationPlaceholder")}
          />
        </div>

        {dynamicFields.length > 0 && (
          <div className="session-form-dynamic">
            <span className="session-form-dynamic-title">
              {t("sessionForm.specificData")} {selectedCategory.name}
            </span>
            {dynamicFields.map((field, index) =>
              renderDynamicField(field, index),
            )}
          </div>
        )}

        <div className="session-form-field">
          <label htmlFor="notes">{t("sessionForm.notes")}</label>
          <textarea
            id="notes"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
          />
        </div>

        <button
          type="submit"
          className="session-form-submit"
          disabled={isSubmitting}
        >
          {isSubmitting ? t("sessionForm.submitting") : t("sessionForm.submit")}
        </button>
      </form>
    </div>
  );
}

export default SessionForm;
