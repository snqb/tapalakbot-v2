(ns tapalakbot.result-store-test
  (:require [clojure.test :refer [deftest is use-fixtures]]
            [tapalakbot.result-store :as result-store]
            [tapalakbot.result-pages :as pages]))

(use-fixtures :each
  (fn [f]
    (with-redefs [result-store/result-pools (atom {})
                  result-store/ad-cache (atom {})]
      (f))))

(defn- open-view [cards shown-count]
  (let [{:keys [cursor-id cards]} (first (result-store/cache-result-groups!
                                          "owner" "query" [{:result-group :direct :cards cards}] {}))]
    (result-store/bind-result-message! "owner" cursor-id 101 :rich
                                       (subvec cards 0 shown-count) "initial")
    (result-store/complete-result-delivery! "owner" cursor-id)
    cursor-id))

(defn- confirm-view [cursor action]
  (let [view (result-store/prepare-result-view! "owner" cursor 101 action)]
    (is (some? view))
    (is (true? (result-store/finish-result-view! view true)))
    view))




 (deftest drill-down-cache-follows-latest-order
   (reset! result-store/ad-cache {})
   (result-store/cache-ads! "tg-drill" [{:id :first} {:id :second}])
   (result-store/cache-ads! "tg-drill" [{:id :second} {:id :first}])
   (is (= :second (:id (result-store/get-ad "tg-drill" 1))))
   (is (= 1 (:result-index (result-store/get-ad "tg-drill" 1)))))

(deftest search-and-drilldown-lifetimes-are-independent
  (reset! result-store/ad-cache {})
  (let [search-only-owner "search-only"
        owner "independent"
        task-id "task-1"
        search-result {:query "camry" :cards [{:id :source}]
                       :candidates [{:id :source}]}]
    (result-store/cache-search! search-only-owner task-id search-result)
    (is (nil? (result-store/get-ad search-only-owner 1)))
    (is (= "camry"
           (:query (result-store/cached-search search-only-owner task-id))))
    (result-store/cache-ads! owner [{:id :drilldown}])
    (result-store/cache-search! owner task-id search-result)
    (swap! result-store/ad-cache assoc-in [owner :created-at] 0)
    (is (nil? (result-store/get-ad owner 1)))
    (is (nil? (get-in @result-store/ad-cache [owner :created-at])))
    (is (nil? (get-in @result-store/ad-cache [owner :cards])))
    (is (= "camry"
           (:query (result-store/cached-search owner task-id))))
    (is (= search-result
           (get-in @result-store/ad-cache [owner :search-result])))))

(deftest cursor-is-bound-to-owner-and-delivered-message
  (let [cursor (open-view [{:id 1} {:id 2}] 2)]
    (is (nil? (result-store/prepare-result-view! "other" cursor 101 :sort-menu)))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 202 :sort-menu)))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :back)))
    (let [view (confirm-view cursor :sort-menu)]
      (is (= [1 2] (mapv :id (:cards view))))
      (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :sort-menu))))))

(deftest stale-state-is-removed-on-access
  (reset! result-store/ad-cache
          {"stale-user" {:created-at 0
                         :cards {1 {:id 1 :title "Expired"}}}})
  (is (nil? (result-store/get-ad "stale-user" 1)))
  (is (empty? @result-store/ad-cache))

  (let [cursor (open-view [{:id 1} {:id 2}] 1)]
    (swap! result-store/result-pools assoc-in [cursor :created-at] 0)
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 :next)))))


(deftest rejected-sort-cannot-consume-an-owned-view
  (let [cursor (open-view [{:id 1 :price 10 :currency "KGS"}] 1)]
    (is (nil? (result-store/prepare-result-view! "other" cursor 101 {:sort :price-desc})))
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 {:sort :invalid})))
    (is (= [1] (mapv :id (:cards (confirm-view cursor {:sort :price-desc})))))))

(deftest expired-sort-never-restores-stale-source-results
  (let [cursor (open-view [{:id 1}] 1)]
    (swap! result-store/result-pools assoc-in [cursor :created-at] 0)
    (is (nil? (result-store/prepare-result-view! "owner" cursor 101 {:sort :price-asc})))))

(deftest confirmed-numbering-preserves-gaps
  (result-store/cache-ads! "owner" [{:id :first :result-index 1}
                                   {:id :third :result-index 3}])
  (is (= :first (:id (result-store/get-ad "owner" 1))))
  (is (nil? (result-store/get-ad "owner" 2)))
  (is (= :third (:id (result-store/get-ad "owner" 3)))))

(deftest partial-group-sorts-the-entire-source-pool
  (let [cards (mapv #(hash-map :id % :price % :currency "KGS") (range 1 9))
        cursor (open-view cards 3)
        view (result-store/prepare-result-view! "owner" cursor 101 {:sort :price-desc})]
    (is (= (vec (range 8 0 -1)) (mapv :id (:pool view))))
    (is (= (vec (range 1 9)) (mapv :result-index (:pool view))))
    (is (= 8 (:id (first (:cards view)))))
    (is (true? (result-store/finish-result-view! view true)))))



(deftest concurrent-clicks-can-reserve-only-one-edit
  (let [cursor (open-view [{:id 1} {:id 2}] 2)
        start (promise)
        workers (vec (repeatedly 2 #(future @start
                                            (result-store/prepare-result-view!
                                             "owner" cursor 101 :sort-menu))))
        _ (deliver start true)
        results (mapv #(deref % 1000 ::timeout) workers)
        prepared (first (filter map? results))]
    (is (= 1 (count (filter map? results))))
    (is (true? (result-store/finish-result-view! prepared true)))))

(deftest grouped-cursors-retain-independent-confirmed-rows
  (let [[direct possible] (result-store/cache-result-groups!
                           "owner" "q" [{:result-group :direct
                                           :cards [{:id :a :price 1 :currency "KGS"}
                                                   {:id :b :price 2 :currency "KGS"}]}
                                          {:result-group :possible :cards [{:id :c}]}] {})
        dc (:cursor-id direct) pc (:cursor-id possible)]
    (doseq [[group message] [[direct 1] [possible 2]]]
      (result-store/bind-result-message! "owner" (:cursor-id group) message :rich (:cards group) "html")
      (result-store/complete-result-delivery! "owner" (:cursor-id group)))
    (let [view (result-store/prepare-result-view! "owner" dc 1 {:sort :price-desc})]
      (is (false? (result-store/finish-result-view! view :unknown)))
      (is (= [:c] (mapv :id (result-store/confirmed-result-cards "owner"))))
      (is (nil? (result-store/reconcile-result-view! "owner" (:cursor-id view) 2)))
      (is (some? (result-store/reconcile-result-view! "owner" (:cursor-id view) 1)))
      (is (= [:b :a :c] (mapv :id (result-store/confirmed-result-cards "owner"))))
      (is (some? (result-store/prepare-result-view! "owner" pc 2 :sort-menu))))))

(deftest empty-and-single-groups
  (is (= [] (result-store/cache-result-groups! "owner" "q" [] {})))
  (doseq [kind [:direct :possible]]
    (let [groups (result-store/cache-result-groups! "owner" "q"
                                                    [{:result-group :direct :cards []}
                                                     {:result-group kind :cards [{:id kind}]}] {})]
      (is (= 1 (count groups)))
      (is (= kind (get-in groups [0 :context :result-group])))
      (is (= 1 (get-in groups [0 :cards 0 :result-index]))))))

(deftest page-history-keeps-exact-previous-rendering
  (with-redefs [pages/page (fn [cards representation _ offset]
                            (let [end (min (count cards) (+ offset (if (zero? offset) 2 1)))]
                              {:cards (subvec cards offset end) :offset offset :next-offset end
                               :representation representation :content (str "page-" offset "-" end)}))]
    (let [cursor (open-view (mapv #(hash-map :id %) (range 5)) 2)
          next-view (confirm-view cursor :next)
          menu (confirm-view (:cursor-id next-view) :sort-menu)
          close (confirm-view (:cursor-id menu) :sort-close)
          back (confirm-view (:cursor-id close) :back)]
      (is (= "page-2-3" (:content menu) (:content close)))
      (is (= "initial" (:content back)))
      (is (= [0 1] (mapv :id (:cards back))))
      (is (false? (get-in back [:context :has-back?]))))))


