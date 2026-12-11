(ns tapalakbot.render-advice
  "Short source facts and closed selector labels for comparing original listings."
  (:require [clojure.string :as str]
            [tapalakbot.listing-facts :as facts]))

(defn excerpt
  "Display-only excerpt; never split a surrogate pair."
  [value limit]
  (let [^String s (str/trim (str value))]
    (if (<= (.length s) limit)
      s
      (let [end (dec limit)
            end (if (Character/isHighSurrogate (.charAt s (dec end))) (dec end) end)]
        (str (str/trimr (subs s 0 end)) "…")))))

(def ^:private conditions
  {"new" "Новое" "used" "Б/у" "refurbished" "Восстановлено"
   "damaged" "Есть повреждение или неисправность" "unknown" "Состояние не указано"})

(defn- source-condition [value]
  (when (or (keyword? value) (string? value))
    (let [s (str/trim (name value))]
      (when-not (str/blank? s) (get conditions (str/lower-case s) s)))))

(defn- short-fact [card title-fields]
  ;; A single value of a multi-valued characteristic could be misleading.
  ;; Use only an entire short field, not a clipped seller or advisor sentence.
  (let [;; Brand/model are identity fields, not descriptions of accessories
        ;; or faults. An entire matching title slot already identifies them.
        source (reduce (fn [c k]
                         (if (some-> (get c k) str str/lower-case title-fields)
                           (dissoc c k) c))
                       (dissoc card :condition :desc :description)
                       [:brand :model "brand" "model"])
        rows (facts/characteristics source)
        counts (frequencies (map first rows))]
    (some (fn [[label value]]
            (when (and (= 1 (counts label))
                       (<= (+ (count label) 2 (count value)) 55)
                       ;; Match the label as well: «128 ГБ» alone does not say
                       ;; whether it describes the device or a bundled card.
                       (not-any? title-fields
                                 (map #(str/lower-case (str label % value)) [" " ": " " - "])))
              (str label ": " value)))
          rows)))

(defn- quoted-statement [block title-fields]
  (let [s (-> block str/trim (str/replace #"^[-*•–—]\s+" "") (str/replace #"\s+" " "))
        bare (str/replace (str/lower-case s) #"[.!?]+$" "")]
    (when (and (<= 1 (count s) 72)
               (re-find #"\p{L}" s)
               (not (re-find #"[:：,;…]$|\.\.\.$" s))
               (= (count (re-seq #"\(" s)) (count (re-seq #"\)" s)))
               (not (title-fields bare))
               (= s (str/join " " (facts/description-points {:desc s}))))
      (str "«" s "»"))))

;; Grammatical continuation, not product vocabulary or a relevance filter.
(def ^:private continuation
  #"(?iuU)^\s*(?:но|не|нет|без|кроме|однако|только|если|при|котор\p{L}*|but|not|except|only)\b")

(defn- closing-quote [paragraph title-fields]
  ;; Never take an optimistic opening sentence and silently drop its ending.
  ;; A compact final statement can stand alone; if it starts as a dependent
  ;; qualification, carry its preceding sentence too or omit the excerpt.
  (when-not (re-find #"\R" paragraph)
    (let [s (str/trim paragraph)
          parts (facts/description-points {:desc s})
          last-point (peek parts)]
      (when (and (next parts) (= s (str/join " " parts)))
        (quoted-statement (if (re-find continuation last-point)
                            (str (nth parts (- (count parts) 2)) " " last-point)
                            last-point)
                          title-fields)))))

(defn- catalogue-lead [paragraph title-fields]
  ;; Many sellers start a line-per-feature list with the exact model/size.
  ;; Require a quantity corroborated by the title, or a following labeled
  ;; catalogue field. Don't detach a following grammatical qualification.
  (let [[opening following] (str/split paragraph #"\R" 3)
        compact (str/replace (str/lower-case opening) #"\s+" "")]
    (when (and following (re-find #"\d" opening)
               (not (re-find #"[:：,;–—-]\s*$" opening))
               (not (re-find continuation following))
               (or (re-find #"^\s*[^:：]{1,40}[:：]\s*\S" following)
                   (some (fn [field]
                           (some #(str/includes? compact (str/replace % #"\s+" ""))
                                 (re-seq #"\d+(?:[.,]\d+)?\s*\p{L}+" field)))
                         title-fields)))
      opening)))

(defn- seller-blocks [source]
  (str/split (str/trim source) #"\R[ \t]*\R|\R(?=[ \t]*[-*•–—][ \t]+)"))

(defn- seller-note [{:keys [desc description]} title-fields]
  (when-let [source (or desc description)]
    (when (string? source)
      (let [blocks (seller-blocks source)
            lead (first blocks)
            quote-block #(quoted-statement % title-fields)]
        ;; Respect seller paragraph/list boundaries, including line-wrapped
        ;; caveats. Never mine arbitrary tail paragraphs (often search tags).
        (or (when (and (next blocks) (<= (count source) 72)) (quote-block source))
            (when lead (or (quote-block lead)
                           (some-> (catalogue-lead lead title-fields) quote-block)
                           (closing-quote lead title-fields)))
            (some #(when (re-find #"^\s*[-*•–—]\s+" %) (quote-block %)) (next blocks)))))))

;; A seller's qualification is a quote, not a parameter value. Select whole
;; statements only: e.g. never turn «включается, но только от сети» into
;; «включается». Do not fill the comparison with unrelated catalogue prose.
(def ^:private qualification
  #"(?iuU)\b(?:но|однако|не|нет|без|только|сломан\p{L}*|разбит\p{L}*|поврежд\p{L}*|неисправ\p{L}*|царапин\p{L}*|трещин\p{L}*|дефект\p{L}*|but|only|except|broken|damaged|not|without)\b")

(defn- seller-caveat [{:keys [desc description] :as card} title-fields]
  (let [source (or desc description)]
    (when (and (string? source) (re-find qualification source))
      (let [note (seller-note card title-fields)]
        (if (and note (re-find qualification note))
          note
          (some #(when (re-find qualification %) (quoted-statement % title-fields))
                (seller-blocks source)))))))

(defn guidance
  "Project exact source qualifications and closed selector warnings separately
   so moving one warning into a native table key cannot consume another."
  [{:keys [condition decision title] :as card} comparing?]
  (let [raw (source-condition condition)
        typed (some-> (:condition decision) name)
        state (or raw (conditions typed))
        damage (conditions "damaged")
        unknown (conditions "unknown")
        ;; A source condition can qualify the selector's warning. Keep both:
        ;; «не включается после зарядки» is not interchangeable with «дефект».
        free-condition (when (and raw (not (some #{raw} (vals conditions)))) raw)
        damaged? (or (= typed "damaged") (= raw damage))
        unknown? (or (= typed "unknown") (= raw unknown))
        risk (some-> (:risk decision) name)
        caution (case risk
                  "suspicious" "Проверить до оплаты"
                  "price_conflict" "Цена или валюта расходится с описанием"
                  "rental_period_missing" "Уточните, за какой период указана цена"
                  "incompatible" "Не соответствует запросу"
                  nil)
        uncertain? (or (= "possible" (some-> (:fit decision) name))
                       (= risk "missing")
                       (#{"weak" "missing"} (some-> (:evidence decision) name)))
        title-fields (into #{(str/lower-case (str title))}
                           (map #(-> % str/trim str/lower-case))
                           (str/split (str title) #","))
        detail (if comparing?
                 (seller-caveat card title-fields)
                 (or (short-fact card title-fields) (seller-note card title-fields)))]
    {:source free-condition :damage (when damaged? damage) :unknown (when unknown? unknown)
     :caution caution :fit (when uncertain? "Неясно, подойдёт ли") :detail detail
     :seller-price (when-let [quote (get-in card [:budget-text-evidence :quote])]
                     (str "В описании: «" quote "»"))
     ;; Don't restate «Новое» after the seller's «почти новое» or «не новое».
     :fallback (when (and state (not (str/includes? (str/lower-case (str title))
                                                    (str/lower-case state))))
                 state)}))

(defn note-lead
  "Local warnings in priority order. A shared or numbered warning is already
   visible on the same page; never replace it with a benign fallback."
  [{:keys [source damage unknown caution fit detail fallback seller-price]} has-facts?
   {:keys [condition-key shared-fit?]}]
  (if-let [parts (seq (keep identity [source damage (when-not condition-key unknown)
                                      seller-price caution (when-not shared-fit? fit) detail]))]
    (str/join " · " parts)
    (when-not (or unknown fit has-facts?) fallback)))

(defn nuance
  "Standalone note for legacy cards and tables without a comparison plan."
  [card comparison-fields]
  (let [values (facts/comparison-brief card comparison-fields)
        lead (note-lead (guidance card (seq comparison-fields)) values nil)]
    (if (and lead values) (str lead " · " values) (or lead values))))
