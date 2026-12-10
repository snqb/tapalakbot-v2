(ns tapalakbot.catalog-flow-test
  (:require [cheshire.core :as json]
            [clj-harness.core :as harness]
            [clojure.string :as str]
            [clojure.test :refer [deftest is testing]]
            [tapalakbot.advice-grounding :as grounding]
            [tapalakbot.agent-model :as agent-model]
            [tapalakbot.core :as core]
            [tapalakbot.jev :as jev]
            [tapalakbot.lalafo :as lalafo]
            [tapalakbot.monitor.subscriptions :as subscriptions]
            [tapalakbot.result-store :as store]))

(defn- tool-call [id name args]
  {"id" id "type" "function"
   "function" {"name" name "arguments" (json/generate-string args)}})

(defn- tool-response [args]
  {:content "" :tool-calls [(tool-call "call-search" "search" args)] :usage {}})

(defn- text-response [text]
  {:content text :tool-calls [] :usage {}})

(defn- search-args [want]
  {"user_want" want "queries" ["пылесос"] "new_request" false
   "price_min" nil "price_max" nil "city_id" nil})

(defn- with-flow
  "Exercise the production graph, selection and tracking with controlled boundaries."
  [{:keys [responses items selection-error empty-selection state]} f]
  (let [calls (atom []) observed (atom []) saves (atom []) tracks (atom [])
        responses (atom responses)
        bot {:config {:name "catalog-test"} :sessions (atom {})
             :on-save (fn [_ session] (swap! saves conj @session))}
        user-id "catalog-user"
        session (harness/get-or-create-session bot user-id)]
    (when state (reset! session (merge @session state)))
    (with-redefs [core/tapalakbot (delay bot)
                  store/ad-cache (atom {})
                  store/result-pools (atom {})
                  agent-model/complete!
                  (fn [request]
                    (swap! calls conj request)
                    (let [response (first @responses)]
                      (swap! responses #(vec (rest %)))
                      (or response (throw (ex-info "Unexpected model call" {})))))
                  lalafo/get-json (fn [_ _ params]
                                    (swap! observed conj [:market params])
                                    {"items" (or items [])})
                  jev/select-cards (fn [query candidates options]
                                     (swap! observed conj [:selection query options])
                                     (when selection-error
                                       (throw (ex-info "selector unavailable" {})))
                                     (let [accepted (if empty-selection []
                                                        (mapv (fn [i card]
                                                                (assoc card :decision
                                                                       {:fit (if (even? i) :direct :possible)}))
                                                              (range) candidates))]
                                       {:cards accepted
                                        :selection {:input-count (count candidates)
                                                    :accepted-count (count accepted)}}))
                  grounding/check (fn [sources checked-cards text]
                                    (swap! observed conj [:grounding sources text])
                                    {:text "Проверенный совет" :cards checked-cards})
                  subscriptions/get-managed-tracks (fn [_] @tracks)
                  subscriptions/create-managed-track!
                  (fn [spec seed-ids]
                    (swap! observed conj [:tracking-create spec seed-ids])
                    (let [row {:id 17 :title (:title spec)
                               :queries (json/generate-string (:queries spec))
                               :price_min (:price-min spec) :price_max (:price-max spec)
                               :city_id (:city-id spec) :enabled 1 :notify_interval 24}]
                      (swap! tracks conj row)
                      {:created? true :track row}))]
      (f {:user-id user-id :session session :calls calls :observed observed
          :saves saves :tracks tracks}))))

(def cards
  (mapv (fn [n] {"id" (str n) "title" (str "Пылесос " n)
                 "price" 1000 "currency" "KGS" "url" (str "/item/" n)})
        (range 1 91)))

(defn- selection-query [observed]
  (second (first (filter #(= :selection (first %)) observed))))

(deftest plain-search-finishes-at-the-graph-boundary
  (doseq [continuation [::omitted false]]
    (testing (str "continue_after_search = " continuation)
      (let [user-text "ищу робота пылесоса"
            invented "робот пылесос с обязательной влажной уборкой"
            args (cond-> (assoc (search-args invented) "new_request" true)
                   (not= continuation ::omitted) (assoc "continue_after_search" continuation))]
        (with-flow {:responses [(assoc (tool-response args) :content "Выдуманный совет модели")]
                    :items cards}
          (fn [{:keys [user-id session calls observed saves]}]
            (let [result (core/ask-stream user-id user-text nil)
                  query (selection-query @observed)
                  fits (frequencies (map #(get-in % [:decision :fit]) (:cards result)))]
              (is (= 1 (count @calls)))
              (is (str/includes? query user-text))
              (is (not (str/includes? query "влажной")))
              (is (= user-text (get-in result [:request :user-want])))
              (is (= (set (map #(get % "id") cards)) (set (map :id (:cards result)))))
              (is (= 90 (:pool-count result)))
              (is (= {:direct 45 :possible 45} fits))
              (is (not-any? #(= :grounding (first %)) @observed))
              (is (= "По описаниям отобрано объявлений: 90." (:text result)))
              (is (= (:text result) (get (peek (get @session "messages")) "content")))
              (is (= (:text result) (get (peek (get (last @saves) "messages")) "content"))))))))))

(deftest comparison-follows-the-buying-task-not-the-selector
  (let [args (assoc (search-args "ноутбук") "queries" ["ноутбук"])
        car (assoc args "user_want" "машина" "queries" ["машина"] "new_request" true)]
    (with-flow {:responses [(tool-response (assoc args "new_request" true
                                                  "compare_by" ["RAM" "ОЗУ" "Процессор"]))
                            (tool-response (assoc args "price_max" 50000))
                            (tool-response car)]
                :items [(assoc (first cards) "params" {"RAM" "16 ГБ" "Процессор" "M1"})]}
      (fn [{:keys [user-id calls observed]}]
        (let [first-view (core/ask-stream user-id "Найди ноутбук" nil)
              refined (core/ask-stream user-id "До 50000 сом" nil)
              other (core/ask-stream user-id "Теперь покажи машины" nil)]
          (is (= ["ОЗУ" "Процессор"] (:compare-by first-view)
                 (get-in first-view [:request :compare-by])
                 (:compare-by refined)))
          (is (empty? (:compare-by other)))
          (is (empty? (get-in other [:request :compare-by])))
          (is (= 1 (:pool-count first-view)))
          (is (not (re-find #"(?iu)ОЗУ|RAM|процессор" (selection-query @observed))))
          (is (= 3 (count @calls))))))))

(deftest clarification-and-follow-up-preserve-resolved-intent
  (let [resolved "пылесос для квартиры до 5000 сом"
        args (assoc (search-args resolved) "price_max" 5000)]
    (with-flow {:responses [(text-response "Какой бюджет?") (tool-response args)]
                :items cards}
      (fn [{:keys [user-id calls observed]}]
        (is (= "Какой бюджет?" (:text (core/ask-stream user-id "Ищу пылесос для квартиры" nil))))
        (let [result (core/ask-stream user-id "до 5000 сом" nil)
              query (selection-query @observed)]
          (is (= 2 (count @calls)))
          (is (str/includes? query "пылесос"))
          (is (str/includes? query "5000"))
          (is (= resolved (get-in result [:request :user-want])))
          (is (= 5000 (get-in result [:request :price-max])))
          (is (= 90 (:pool-count result))))))))

(deftest empty-catalog-is-not-a-search-failure
  (doseq [failure? [false true]]
    (testing (if failure? "selector unavailable" "valid empty selection")
      (with-flow {:responses [(tool-response (search-args "пылесос"))]
                  :items (take 2 cards) :empty-selection (not failure?)
                  :selection-error failure?}
        (fn [{:keys [user-id calls observed]}]
          (let [result (core/ask-stream user-id "пылесос" nil)]
            (is (= 1 (count @calls)))
            (is (some #(= :selection (first %)) @observed))
            (is (= (if failure? :unavailable :ok) (:search-status result)))
            (is (empty? (:cards result)))
            (is (not (str/blank? (:text result))))
            (if failure?
              (is (str/includes? (:text result) "Не удалось"))
              (is (not (str/includes? (:text result) "Не удалось"))))))))))

(deftest advisor-continuation-uses-preview-and-grounding
  (let [resolved "пылесос для квартиры до 5000 сом"
        args (assoc (search-args resolved) "continue_after_search" true "price_max" 5000)
        state {"data" {"buying-request"
                       {:task-id "task" :user-want resolved :queries ["пылесос"]
                        :advice {:task-key {:task-id "task"}
                                 :sources [{:id "r1" :title "Guide"
                                            :url "https://example.org/guide"
                                            :text "Evidence"}]}}}}]
    (with-flow {:responses [(tool-response args) (text-response "Непроверенный совет")]
                :items (take 2 cards) :state state}
      (fn [{:keys [user-id session calls observed saves]}]
        (let [result (core/ask-stream user-id "Найди варианты и посоветуй, какой выбрать" nil)
              messages (:messages (second @calls))
              tool-content (get (some #(when (= "tool" (get % "role")) %) messages) "content")
              ground (first (filter #(= :grounding (first %)) @observed))]
          (is (= 2 (count @calls)))
          (is (= "Проверенный совет" (:text result)))
          (is (= "Непроверенный совет" (nth ground 2)))
          (is (= "r1" (:id (first (second ground)))))
          (is (= (:text result) (get (peek (get @session "messages")) "content")))
          (is (= (:text result) (get (peek (get (last @saves) "messages")) "content")))
          (is (= resolved (get-in result [:request :user-want])))
          (is (= 2 (:pool-count result)))
          (is (= 2 (get (json/parse-string tool-content) "accepted-total")))
          (is (not (str/includes? tool-content "1000"))))))))

(deftest search-and-tracking-then-refinement-keep-association
  (let [want "робот пылесос"
        first-args (assoc (search-args want) "new_request" true)
        batch {:content "" :usage {}
               :tool-calls [(tool-call "search-1" "search" first-args)
                            (tool-call "track-1" "tracking" {"action" "create"})]}
        refined "робот пылесос до 5000 сом"]
    (with-flow {:responses [batch (text-response "Отслеживание включено.")
                           (tool-response (assoc (search-args refined) "price_max" 5000))]
                :items (take 2 cards)}
      (fn [{:keys [user-id calls observed tracks]}]
        (let [first-result (core/ask-stream user-id "Найди робот пылесос и отслеживай" nil
                                            {:chat-id 123 :thread-id 9})
              task-id (get-in first-result [:request :task-id])
              [_ spec seeds] (first (filter #(= :tracking-create (first %)) @observed))
              result (core/ask-stream user-id "до 5000 сом" nil {:chat-id 123 :thread-id 9})]
          (is (= 3 (count @calls)))
          (is (= 1 (count @tracks)))
          (is (= "catalog-user" (:user-id spec)))
          (is (= "123" (:chat-id spec)))
          (is (= 9 (:thread-id spec)))
          (is (= #{"1" "2"} (set seeds)))
          (is (= 17 (get-in first-result [:request :tracking-id])))
          (is (= task-id (get-in result [:request :task-id])))
          (is (= 17 (get-in result [:request :tracking-id])))
          (is (= refined (get-in result [:request :user-want])))
          (is (= 5000 (get-in result [:request :price-max])))
          (is (= 2 (:pool-count result))))))))
