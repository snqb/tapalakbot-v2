(ns tapalakbot.search
  "Full-source Lalafo collection, deterministic budget checks and JEV selection."
  (:require [tapalakbot.query-builder :as qb]
            [tapalakbot.budget-fx :as fx]
            [tapalakbot.rental-search :as rental]
            [tapalakbot.lalafo :as lalafo]
            [tapalakbot.lalafo-collection :as collection]
            [tapalakbot.jev :as jev]
            [clojure.string :as str]
            [clojure.tools.logging :as log]))

(def tool-schema
  [:map
   [:user_want :string]
   [:queries [:vector :string]]
   rental/category-schema
   [:compare_by {:optional true
                 :description "Up to four display field names, explicit requests first. Laptop RAM, CPU, disk capacity: use ОЗУ, Процессор, Накопитель respectively, never generic Объём памяти. Cars: Пробег, Год, Коробка передач. Use the relevant attribute label for other categories. Never supply values."}
    [:vector {:max 4} [:string {:min 1 :max 80}]]]
   [:price_min [:maybe :int]]
   [:price_max [:maybe :int]]
   [:price_currency {:optional true} [:maybe :string]]
   [:clear_budget {:optional true} :boolean]
   [:city_id [:maybe :int]]
   [:continue_after_search {:optional true} :boolean]
   [:new_request :boolean]])

(defn lalafo-item->card
  "Normalize source facts without shortening descriptions or inferring specifications."
  [item]
  (let [images (get item "images")
        image-url (fn [image]
                    (if (string? image) image
                        (or (get image "original_url") (get image "thumbnail_url"))))]
    (merge
     (collection/card-specs item)
     {:id (get item "id")
     :title (get item "title")
     :desc (or (get item "desc") (get item "description") "")
     :price (get item "price")
     :currency (get item "currency")
     :price-type (get item "price_type")
     :price-kgs (get item "price_kgs")
     :url (get item "url")
     :platform :lalafo
     :image (or (some image-url images) (get item "image") (get item "image_url"))
     :images (vec (keep image-url images))
     :city (get item "city")
     :condition (get item "condition")
      :params (get item "params")})))

(defn card-price-kgs
  "Return a known KGS amount, never treating a raw foreign-currency price as KGS."
  [{:keys [price price-kgs currency]}]
  (cond
    (number? price-kgs) price-kgs
    (and (number? price)
         (contains? #{"KGS" "СОМ"} (str/upper-case (str currency)))) price
    :else nil))

(defn- in-range? [amount lo hi]
  (and (or (nil? lo) (<= lo amount)) (or (nil? hi) (<= amount hi))))

(defn- candidate-filter [currency lo hi converted skipped allow-leads?]
  (if-not (or lo hi)
    lalafo-item->card
    (fn [row]
      (let [quote (when allow-leads? (rental/text-price row))
            native (if quote (when (= currency (:currency quote)) (:amount quote))
                       (collection/comparable-price row currency))
            card #(cond-> (lalafo-item->card row) quote (assoc :budget-text-evidence quote))]
        (if (some? native)
          (when (in-range? native lo hi) (card))
          (when-not (= currency "KGS")
            (when-some [kgs (if quote (when (= "KGS" (:currency quote)) (:amount quote))
                                (collection/comparable-price row "KGS"))]
              (if-let [{:keys [price-min price-max as-of]} @converted]
                (when (in-range? kgs price-min price-max)
                  (assoc (card) :budget-comparison
                         {:price kgs :currency "KGS" :price-min price-min :price-max price-max :as-of as-of}))
                (do (vswap! skipped inc) nil)))))))))

(defn- compute-stats [cards]
  (let [prices (vec (keep card-price-kgs cards))]
    (if (seq prices)
      {:avg (long (/ (reduce + prices) (count prices)))
       :min (apply min prices) :max (apply max prices) :count (count prices)}
      {:count 0})))

(defn- search-terms [query supplied]
  (let [terms (->> supplied
                   (filter string?)
                   (map str/trim)
                   (remove str/blank?)
                   distinct
                   (take 3)
                   vec)]
    (if (seq terms) terms [query])))

(defn search
  "Collect up to 200 full listings, apply source-bound budgets, then select with JEV.
   :queries are short keyword variants supplied by the conversation agent.
   :query remains the complete user intent used by the semantic selector."
  ([user-query] (search user-query {}))
  ([user-query {:keys [queries price-min price-max city-id category-id status-cb
                      budget-override? budget-currency excluded-ids] :as opts}]
   (let [parsed (qb/parse user-query)
         minimum (if budget-override? price-min (or (:price-min parsed) price-min))
         maximum (if budget-override? price-max (or (:price-max parsed) price-max))
         currency (collection/normalize-currency
                   (if (contains? opts :budget-currency)
                     budget-currency
                     (or (:budget-currency parsed) "KGS")))
         effective-query (if budget-override?
                           (str (:query parsed) "\nДействующий бюджет в " currency ": "
                                (if (or minimum maximum)
                                  (str (when minimum (str "от " minimum " "))
                                       (when maximum (str "до " maximum)))
                                  "без ограничений"))
                           user-query)
         terms (search-terms (:query parsed) queries)
         discovery-id (rental/categories (:rental-category opts))
         allow-leads? (boolean (and discovery-id (:allow-rental-leads? opts)))
         limits {:price-min minimum :price-max maximum :budget-currency currency}
         converted (delay (if (= "KGS" currency) limits (fx/kgs-bounds currency minimum maximum)))
         selection-opts (cond-> limits
                          discovery-id (assoc :rental-category (:rental-category opts))
                          allow-leads? (assoc :allow-rental-leads? true))
         base {:query effective-query :platforms [:lalafo]
               :qb-result (merge parsed selection-opts)}
         excluded (set (map str excluded-ids))
         fx-skipped (volatile! 0)]
     (try
       (when (and (:mixed-currencies? parsed) (not budget-override?))
         (throw (ex-info "Cannot compare bounds stated in different currencies" {:type :mixed-budget-currency})))
       (when (and (or minimum maximum)
                  (not (and currency
                            (try (java.util.Currency/getInstance currency) true
                                 (catch IllegalArgumentException _ false)))))
         (throw (ex-info "Budget currency is unknown" {:type :unknown-budget-currency})))
       (when status-cb (status-cb "Собираю объявления с Lalafo…"))
       (let [{candidates :items collection :stats}
             (lalafo/collect terms {:city-id city-id :category-id category-id
                                    :discovery-category-id discovery-id
                                    :discovery-kgs-bounds (when (and discovery-id (or minimum maximum))
                                                            (rental/discovery-bounds @converted))
                                    :excluded-ids excluded
                                    :candidate (candidate-filter currency minimum maximum converted fx-skipped allow-leads?)})
             collection (assoc collection :fx-unavailable-skipped @fx-skipped)
             selected (jev/select-cards effective-query candidates
                                        (assoc selection-opts :status-cb status-cb))
             cards (vec (:cards selected))]
         (when (and (empty? cards) (or (pos? (:failed-queries collection))
                                       (pos? @fx-skipped)))
           (throw (ex-info "Incomplete marketplace scan has no confirmed listings"
                           {:type :collection-unavailable :collection collection})))
         (log/info :search-selected :query user-query :raw (:raw collection)
                   :candidates (count candidates) :accepted (count cards)
                   :pages (:pages collection) :queries (:queries collection)
                   :budget-currency currency :price-min minimum :price-max maximum
                   :fx-unavailable-skipped @fx-skipped
                   :model (get-in selected [:selection :model]))
         (merge base {:cards cards :stats (compute-stats cards)
                      :evaluated-ids (mapv :id candidates)
                      :candidates candidates
                      :selection (:selection selected)
                      :collection collection
                      :search-status :ok}))
       (catch Exception e
         (log/error e :search-unavailable :query user-query :type (:type (ex-data e)))
         (merge base {:cards [] :stats {:count 0} :search-status :unavailable
                      :collection (:collection (ex-data e))
                      :error "Не удалось проверить объявления. Это не означает, что подходящих вариантов нет. Попробуйте повторить поиск позже."}))))))

(defn reselect-cards
  "Reconcile inspected owned candidates without changing their source facts."
  [result inspected]
  (let [selected (jev/select-cards (:query result) inspected
                                   (select-keys (:qb-result result) [:price-min :price-max :budget-currency
                                                                    :rental-category :allow-rental-leads?]))
        ids (set (map (comp str :id) inspected))
        accepted (vec (concat (remove #(contains? ids (str (:id %))) (:cards result))
                              (:cards selected)))
        updates (into {} (map (juxt (comp str :id) identity)) inspected)
        counts (frequencies (map #(get-in % [:decision :fit]) accepted))]
    (-> result
        (assoc :cards accepted :stats (compute-stats accepted))
        (update :candidates #(mapv (fn [card] (get updates (str (:id card)) card)) %))
        (update :selection merge
                {:accepted-count (get counts :direct 0)
                 :uncertain-count (get counts :possible 0)
                 :rejected-count (- (count (:evaluated-ids result)) (count accepted))}))))
