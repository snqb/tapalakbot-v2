(ns tapalakbot.lalafo-collection
  "Pure normalization and deterministic collection helpers for Lalafo results."
  (:require [clojure.string :as str])
  (:import [java.net URI]))

(def lalafo-host "https://lalafo.kg")

(defn canonical-url
  "Return an HTTPS Lalafo listing URL, or nil for malformed/non-Lalafo URLs."
  [raw-url]
  (when (and (string? raw-url) (not (str/blank? raw-url)))
    (let [url (cond
                 (str/starts-with? raw-url "//") (str "https:" raw-url)
                 (str/starts-with? raw-url "/") (str lalafo-host raw-url)
                 :else raw-url)]
      (try
        (let [uri (URI/create url)
              scheme (some-> (.getScheme uri) str/lower-case)
              host (some-> (.getHost uri) str/lower-case)]
          (when (and (#{"http" "https"} scheme)
                     (= "lalafo.kg" host)
                     (nil? (.getUserInfo uri))
                     (or (= -1 (.getPort uri)) (= 443 (.getPort uri))))
            (if (= "http" scheme)
              (str "https://lalafo.kg" (.getRawPath uri)
                   (when (.getRawQuery uri) (str "?" (.getRawQuery uri)))
                   (when (.getRawFragment uri) (str "#" (.getRawFragment uri))))
              url)))
        (catch IllegalArgumentException _ nil)))))

(defn- image-url
  [image]
  (let [raw (cond
               (string? image) image
               (map? image) (or (get image "original_url")
                                (get image "originalUrl")
                                (get image "url")
                                (get image "image_url")
                                (get image "thumbnail_url"))
               :else nil)]
    (when (and (string? raw) (not (str/blank? raw)))
      (try
        (let [uri (URI/create raw)
              scheme (some-> (.getScheme uri) str/lower-case)]
          (when (and (#{"http" "https"} scheme)
                     (not (str/blank? (.getHost uri)))
                     (nil? (.getUserInfo uri)))
            raw))
        (catch IllegalArgumentException _ nil)))))

(defn source-images
  "Extract original source image URLs without replacing them with thumbnails."
  [images]
  (->> (if (sequential? images) images [])
       (map image-url)
       (filter #(and (string? %) (not (str/blank? %))))
       vec))

(def ^:private specification-names
  ["year" "mileage" "engine" "engine_volume" "gearbox" "transmission" "fuel"
   "fuel_type" "body_type" "drive" "color" "colour" "brand" "model"])

(defn card-specs
  "Read only the source's top-level product specifications, from JSON or a card."
  [source]
  (reduce (fn [specs field]
            (let [k (keyword field)]
              (if-let [entry (or (find source k) (find source field))]
                (assoc specs k (val entry))
                specs)))
          {} specification-names))

(defn normalize-item
  "Preserve the source listing fields needed by downstream selectors.
   Invalid IDs or non-HTTP(S) source URLs are rejected; no quality heuristics are applied."
  [item]
  (when (map? item)
    (let [id (get item "id")
          url (canonical-url (or (get item "url")
                                 (get item "canonical_url")
                                 (get item "canonicalUrl")))
          title (or (get item "title") "")
          desc (or (get item "description") (get item "desc") "")
          images (source-images (get item "images"))
          image (or (image-url (get item "image"))
                    (image-url (get item "image_url"))
                    (first images))
          price-kgs (or (get item "price_kgs")
                        (get item "priceKgs")
                        (get item "price_kgs_equivalent")
                        (when (= "KGS" (get-in item ["national_price" "currency" "code"]))
                          (get-in item ["national_price" "price"])))]
      (when (and (some? id) url)
        (merge (select-keys item specification-names)
               {"id" id
         "title" (if (string? title) title (str title))
         "desc" (if (string? desc) desc (str desc))
         "price" (get item "price")
         "currency" (get item "currency")
         "price_kgs" price-kgs
         "price_type" (get item "price_type")
         "url" url
         "image" image
         "images" images
         "city" (or (get item "city") (get item "location"))
         "condition" (get item "condition")
         "params" (or (get item "params")
                       (get item "parameters")
                       (get item "attributes"))})))))

(defn- round-robin-items
  "Interleave page result item vectors in query order, preserving each page order."
  [page-results]
  (let [item-vectors (mapv #(vec (or (:items %) [])) page-results)
        max-items (reduce max 0 (map count item-vectors))]
    (for [offset (range max-items)
          items item-vectors
          :let [item (nth items offset nil)]
          :when item]
      item)))

(defn- fill-pool [pool pages limit candidate discovery?]
  ;; Treat the category as one lane and all keywords together as the other.
  ;; This gives each side half the slots while both have rows, regardless of
  ;; the number of keyword variants; each keyword still has its own cursor.
  ;; A malformed occurrence must not hide a later valid source record.
  (reduce
   (fn [{:keys [seen items] :as pool} raw]
     (let [id (some-> (get raw "id") str)]
       (if (or (nil? id) (contains? seen id))
         pool
         (if-let [item (normalize-item raw)]
           (let [pool (update pool :seen conj id)]
             (if-let [eligible (candidate item)]
               (if (= limit (count items))
                 (reduced (assoc pool :overflow? true))
                 (update pool :items conj eligible))
               pool))
           pool))))
   pool (if (and discovery? (= 0 (:query-index (first pages))) (next pages))
          (round-robin-items [(first pages)
                              {:items (round-robin-items (rest pages))}])
          (round-robin-items pages))))

(defn normalize-currency
  [currency]
  (some-> currency str str/trim str/upper-case
          (str/replace "СОМ" "KGS")))

(defn- numeric
  [value]
  (cond
    (number? value) value
    (string? value) (let [s (str/trim value)]
                      (when (re-matches #"\d+(?:\h\d{3})*(?:[.,]\d{1,2})?" s)
                        (bigdec (-> s (str/replace #"\h" "") (str/replace "," ".")))))
    :else nil))

(defn comparable-price
  "Return a price only when it is comparable to the requested budget currency."
  [item budget-currency]
  (let [budget-currency (normalize-currency (or budget-currency "KGS"))
        currency (normalize-currency (get item "currency"))
        raw-price (numeric (get item "price"))
        price-kgs (numeric (get item "price_kgs"))]
    (cond
      (and (= budget-currency "KGS") price-kgs) price-kgs
      (and (= budget-currency "KGS") (= currency "KGS")) raw-price
      (and (= currency budget-currency) (not= budget-currency "KGS")) raw-price
      :else nil)))

(defn within-budget?
  "Compare only known same-currency prices; unknown/missing prices remain visible."
  [item price-min price-max budget-currency]
  (if-let [price (comparable-price item budget-currency)]
    (and (or (nil? price-min) (<= (bigdec price-min) price))
         (or (nil? price-max) (<= price (bigdec price-max))))
    true))

(defn has-next-page?
  [{:keys [has-more? total-count items page]} per-page]
  (or has-more?
      (and (number? total-count)
           (pos? (count items))
           (> total-count (* page per-page)))))

(defn- advance-query [{:keys [visited] :as state} result per-page max-pages]
  ;; Overlap with another keyword says nothing about this keyword's next page.
  ;; Even an out-of-budget or already-delivered ID is evidence of cursor progress.
  (let [ids (into visited (keep #(some-> (get % "id") str)) (:items result))
        more? (and (:ok? result) (has-next-page? result per-page))
        next? (and more? (< (:page result) max-pages) (> (count ids) (count visited)))]
    (assoc state :visited ids :page (inc (:page result)) :next? next?
           :truncated? (and more? (not next?))
           :failed? (or (:failed? state) (:failed? result))
           :succeeded? (or (:succeeded? state) (:ok? result)))))

(defn- fetch-concurrently
  "Run at most three page requests at a time, retaining request order."
  [fetch-page requests]
  (vec
   (mapcat (fn [batch]
             (let [futures (mapv (fn [request]
                                   (future
                                     (try
                                       (assoc (fetch-page request)
                                              :query-index (:query-index request)
                                              :page (:page request))
                                       (catch Exception e
                                         {:ok? false :failed? true :items []
                                          :page (:page request)
                                          :query-index (:query-index request)
                                          :error e}))))
                                 batch)]
               (mapv deref futures)))
           (partition-all 3 requests))))

(defn collect-candidates
  "Fill up to 200 eligible slots. With :discovery-category-id, scan a
   category-only lane and independent keyword lanes, interleaving the category
   and the round-robin keyword stream 1:1 on each page. The first valid source
   occurrence owns an ID. :candidate maps a normalized row to a value or nil."
  [queries opts fetch-page]
  (let [limit (min 200 (max 1 (int (or (:candidate-limit opts) 200))))
        max-pages (max 1 (int (or (:max-pages opts) 5)))
        per-page (max 1 (int (or (:per-page opts) 200)))
        candidate (or (:candidate opts) identity)
        discovery-id (:discovery-category-id opts)
        request-opts {:city-id (:city-id opts) :per-page per-page}
        lanes (cond-> (mapv (fn [q] {:query q :category-id (:category-id opts)}) queries)
                discovery-id (->> (into [{:query nil :category-id discovery-id
                                          :discovery-kgs-bounds (:discovery-kgs-bounds opts)}])))]
    (loop [states (mapv (fn [i lane]
                          (assoc lane :query-index i :page 1 :next? true :visited #{}))
                        (range) lanes)
           pool {:seen (or (:excluded-ids opts) #{}) :items []}]
      (let [active (filterv :next? states)]
        (if (or (empty? active) (= limit (count (:items pool))))
          {:items (:items pool)
           :raw (count (reduce into #{} (map :visited states)))
           :pages (reduce + 0 (map #(dec (:page %)) states))
           :queries (count states)
           :failed-queries (count (filter :failed? states))
           :succeeded-queries (count (filter :succeeded? states))
           :truncated (boolean (or (:overflow? pool) (seq active) (some :truncated? states)))}
          (let [requests (mapv #(merge request-opts (select-keys % [:query-index :query :category-id
                                                                     :discovery-kgs-bounds :page])) active)
                pages (fetch-concurrently fetch-page requests)]
            (recur (reduce (fn [ss page]
                             (update ss (:query-index page) advance-query page per-page max-pages))
                           states pages)
                   (fill-pool pool pages limit candidate (some? discovery-id)))))))))
