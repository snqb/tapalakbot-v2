(ns tapalakbot.agent-tracking
  "Agent-facing tracking operations; identity and destinations come only from transport."
  (:require [cheshire.core :as json]
            [tapalakbot.conversation :as conversation]
            [tapalakbot.monitor.store :as store]
            [tapalakbot.query-budget :as budget]
            [tapalakbot.rental-search :as rental]
            [tapalakbot.tracking :as tracking]))

(def schema
  [:map
   [:action [:enum "create" "list" "update" "pause" "resume" "stop"]]
   [:id {:optional true} :int]
   [:user_want {:optional true} :string]
   [:queries {:optional true} [:vector :string]]
   rental/category-schema
   [:price_min {:optional true} [:maybe :int]]
   [:price_max {:optional true} [:maybe :int]]
   [:price_currency {:optional true} :string]
   [:city_id {:optional true} [:maybe :int]]
   [:notify_interval {:optional true} :int]
   [:new_request {:optional true} :boolean]])

(defn- safe-track [row]
  (assoc (select-keys row [:id :title :price_min :price_max :city_id
                           :notify_interval :enabled :notify_count])
         :price_currency (if (contains? row :budget_currency) (:budget_currency row) "KGS")
         :queries (store/parse-track-queries (:queries row))))

(defn context-text [owner]
  (when (:chat-id owner)
    (let [result (tracking/manage! owner :list {})]
      (when (= :ok (:status result))
        (str "\nРЕАЛЬНО СОХРАНЁННОЕ ОТСЛЕЖИВАНИЕ В ЭТОЙ БЕСЕДЕ\n"
             (json/generate-string (mapv safe-track (:tracks result)))
             "\nДля изменения фильтра обновляй полный user_want вместе с новыми границами. "
             "enabled=0 означает паузу. Не обещай действие без подтверждения инструмента.")))))

(def ^:private argument-fields
  {"user_want" :title "queries" :queries
   "price_min" :price-min "price_max" :price-max "price_currency" :budget-currency "city_id" :city-id
   "rental_category" :rental-category
   "notify_interval" :notify-interval})

(defn- supplied-fields [args]
  (reduce-kv (fn [fields argument field]
               (if (contains? args argument)
                 (assoc fields field (get args argument))
                 fields))
             {} argument-fields))

(defn- budget-amendment [args]
  (let [parsed (when (string? (get args "user_want"))
                 (budget/parse (get args "user_want")))
        explicit-currency? (contains? args "price_currency")
        conflicting-bounds? (some (fn [[argument field]]
                                    (let [text-value (get-in parsed [:bounds field])]
                                      (and (contains? args argument) (some? text-value)
                                           (not= text-value (get args argument)))))
                                  [["price_min" :price-min] ["price_max" :price-max]])]
    (cond
      (:mixed-currencies? parsed) {:error "Уточните валюту бюджета."}
      conflicting-bounds? {:error "Уточните границы бюджета."}
      (and explicit-currency?
           (not (and (string? (get args "price_currency"))
                     (re-matches #"[A-Z]{3}" (get args "price_currency")))))
      {:error "Уточните валюту бюджета."}
      :else (cond-> (into {} (filter (comp some? val)) (:bounds parsed))
              (or (:budget-currency parsed) explicit-currency?)
              (assoc :budget-currency (or (:budget-currency parsed) (get args "price_currency")))))))

(defn- creation-spec [request args fields]
  (let [request (when-not (true? (get args "new_request")) request)
        unit (get request :budget-currency "KGS")
        inherit? (= unit (get fields :budget-currency unit))]
    (merge {:title (:user-want request) :queries (:queries request)
            :rental-category (when (and (= (:title fields (:user-want request)) (:user-want request))
                                        (= (:queries fields (:queries request)) (:queries request)))
                               (:rental-category request))
            :price-min (when inherit? (:price-min request)) :price-max (when inherit? (:price-max request))
            :budget-currency unit :city-id (:city-id request) :excluded-ids (vec (:excluded-ids request))
            :seed-ids (vec (:pool-ids request))}
           fields)))

(defn- remembered-request [track]
  {:user-want (:title track)
   :queries (store/parse-track-queries (:queries track))
   :price-min (:price_min track) :price-max (:price_max track)
   :budget-currency (if (contains? track :budget_currency) (:budget_currency track) "KGS")
   :city-id (:city_id track)
   :rental-category (:rental_category track)
   :excluded-ids (store/parse-track-excluded-ids (:excluded_ids track))})

(defn execute
  "The model chooses the action/spec, never the owner or notification destination."
  [session owner args]
  (let [action (keyword (get args "action" ""))
        request (conversation/current session)
        id (or (get args "id") (:tracking-id request)
               (when-not (contains? #{:create :list} action)
                 (let [tracks (:tracks (tracking/manage! owner :list {}))]
                   (when (= 1 (count tracks)) (:id (first tracks))))))
        amendment (budget-amendment args)
        fields (merge (supplied-fields args) amendment)
        spec (if (= :create action) (creation-spec request args fields) (assoc fields :id id))
        result (cond
                 (and (contains? #{:create :update} action) (:error amendment))
                 {:status :invalid :error (:error amendment)}
                 (and (contains? #{:update :pause :resume :stop} action) (nil? id))
                 {:status :ambiguous :error "Уточните, какое отслеживание изменить."}
                 :else (tracking/manage! owner action spec))
        track (:track result)]
    (when (and session track
               (or (= :create action) (= (:tracking-id request) (:id track)))
               (contains? #{:created :existing :updated :paused :resumed :stopped} (:status result)))
      (conversation/remember-tracking!
       session (if (contains? #{:create :update} action) (remembered-request track) {})
       (when-not (= :stopped (:status result)) (:id track))
       (and (not= :stopped (:status result)) (= 1 (:enabled track)))
       (and (= :create action) (true? (get args "new_request")))))
    (cond-> (select-keys result [:status :error])
      track (assoc :track (safe-track track))
      (:tracks result) (assoc :tracks (mapv safe-track (:tracks result))))))
