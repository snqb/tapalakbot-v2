(ns tapalakbot.search
  "Full-source Lalafo collection, deterministic budget checks and JEV selection."
  (:require [tapalakbot.query-builder :as qb]
            [tapalakbot.lalafo :as lalafo]
            [tapalakbot.lalafo-collection :as collection]
            [tapalakbot.jev :as jev]
            [clojure.string :as str]
            [clojure.tools.logging :as log]))

(def tool-schema
  [:map
   [:user_want :string]
   [:queries [:vector :string]]
   [:compare_by {:optional true
                 :description "Up to four display field names, explicit requests first. Laptop RAM, CPU, disk capacity: use ОЗУ, Процессор, Накопитель respectively, never generic Объём памяти. Cars: Пробег, Год, Коробка передач. Use the relevant attribute label for other categories. Never supply values."}
    [:vector {:max 4} [:string {:min 1 :max 80}]]]
   [:price_min [:maybe :int]]
   [:price_max [:maybe :int]]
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

(defn- within-budget? [card minimum maximum]
  (if (or minimum maximum)
    (when-let [price (card-price-kgs card)]
      (and (or (nil? minimum) (<= minimum price))
           (or (nil? maximum) (<= price maximum))))
    true))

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
                      budget-override? excluded-ids]}]
   (let [parsed (qb/parse user-query)
         minimum (if budget-override? price-min (or (:price-min parsed) price-min))
         maximum (if budget-override? price-max (or (:price-max parsed) price-max))
         effective-query (if budget-override?
                           (str (:query parsed) "\nДействующий бюджет в сомах: "
                                (if (or minimum maximum)
                                  (str (when minimum (str "от " minimum " "))
                                       (when maximum (str "до " maximum)))
                                  "без ограничений"))
                           user-query)
         terms (search-terms (:query parsed) queries)
         base {:query effective-query :platforms [:lalafo]
               :qb-result (assoc parsed :price-min minimum :price-max maximum)}
         excluded (set (map str excluded-ids))]
     (try
       (when status-cb (status-cb "Собираю объявления с Lalafo…"))
       (let [{candidates :items collection :stats}
             (lalafo/collect terms {:city-id city-id :category-id category-id
                                    :price-min minimum :price-max maximum :excluded-ids excluded
                                    :candidate (fn [row]
                                                 (let [card (lalafo-item->card row)]
                                                   (when (within-budget? card minimum maximum) card)))})
             selected (jev/select-cards effective-query candidates
                                        {:status-cb status-cb
                                         :price-min minimum :price-max maximum})
             cards (vec (:cards selected))]
         (when (and (empty? cards) (pos? (:failed-queries collection)))
           (throw (ex-info "Incomplete marketplace scan has no confirmed listings"
                           {:type :collection-unavailable})))
         (log/info :search-selected :query user-query :candidates (count candidates)
                   :accepted (count cards) :model (get-in selected [:selection :model]))
         (merge base {:cards cards :stats (compute-stats cards)
                      :evaluated-ids (mapv :id candidates)
                      :candidates candidates
                      :selection (:selection selected)
                      :collection collection
                      :search-status :ok}))
       (catch Exception e
         (log/error e :search-unavailable :query user-query :type (:type (ex-data e)))
         (merge base {:cards [] :stats {:count 0} :search-status :unavailable
                      :error "Не удалось проверить объявления. Это не означает, что подходящих вариантов нет. Попробуйте повторить поиск позже."}))))))

(defn reselect-cards
  "Reconcile inspected owned candidates without changing their source facts."
  [result inspected]
  (let [selected (jev/select-cards (:query result) inspected
                                   (select-keys (:qb-result result) [:price-min :price-max]))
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
